import { and, asc, type Database, type Executor, eq, inArray, notInArray, schema } from "@agenteschat/db";
import { ValidationError } from "./errors";
import type { IssuePriority } from "./issues";

/**
 * The fields a project shared from GitHub brings with it (ADR 0327): its own priority scale and any other single choice
 * it has, by GitHub's own ids. The board's passes bring them (`team-board-sync.ts`); a task keeps the option chosen in
 * each (`issues.field_values`). A project of the workspace's own has none: its tasks are low, normal or high.
 */
const { issueFields } = schema;

export type IssueFieldRow = typeof issueFields.$inferSelect;
export type FieldKind = IssueFieldRow["kind"];
export interface FieldOption {
  id: string;
  name: string;
  /** One of the roles' colors, or `#rrggbb`. */
  color: string;
  /** Of a priority: which of the workspace's three it reads as. */
  level?: IssuePriority;
}

/** The ones a task has one choice of: the labels are many, and its status is its column. */
export type ChoiceKind = Exclude<FieldKind, "labels" | "status">;
const isChoice = (kind: FieldKind): kind is ChoiceKind => kind !== "labels" && kind !== "status";

/** A field as its project's tasks offer it. */
export interface ProjectField {
  id: string;
  kind: Exclude<FieldKind, "status">;
  name: string;
  options: FieldOption[];
}

/** What a task has in one of its project's fields. */
export interface IssueFieldValue {
  id: string;
  kind: ChoiceKind;
  name: string;
  value: FieldOption;
}

/** A project's fields as the apps read them, its status apart (`statusColors`). */
export const fieldRefs = (rows: readonly IssueFieldRow[]): ProjectField[] =>
  rows.flatMap(({ id, kind, name, options }) => (kind === "status" ? [] : [{ id, kind, name, options }]));

/** The color each board column has in the project on GitHub: its status's options are kept by the column they are. */
export const statusColors = (rows: readonly IssueFieldRow[]) =>
  (rows.find((f) => f.kind === "status")?.options ?? []).map((o) => ({ columnId: o.id, color: o.color }));

export const projectFields = (db: Executor, orgId: string, projectId: string) =>
  db
    .select()
    .from(issueFields)
    .where(and(eq(issueFields.orgId, orgId), eq(issueFields.projectId, projectId)))
    .orderBy(asc(issueFields.position));

/** The fields of these tasks' projects, by project. */
export async function fieldsByProject(db: Executor, projectIds: (string | null)[]) {
  const ids = [...new Set(projectIds.filter((id): id is string => id !== null))];
  const rows = ids.length
    ? await db.select().from(issueFields).where(inArray(issueFields.projectId, ids)).orderBy(asc(issueFields.position))
    : [];
  const found = new Map<string, IssueFieldRow[]>();
  for (const f of rows) found.set(f.projectId, [...(found.get(f.projectId) ?? []), f]);
  return found;
}

/** What a task has in each field, an option that is gone left out. */
export const fieldValuesOf = (fields: readonly IssueFieldRow[], values: Record<string, string>): IssueFieldValue[] =>
  fields.flatMap(({ id, kind, name, options }) => {
    const value = options.find((o) => o.id === values[id]);
    return isChoice(kind) && value ? [{ id, kind, name, value }] : [];
  });

/** The option a level is chosen as: the first that reads as it. */
export const optionOfLevel = (field: Pick<IssueFieldRow, "options">, level: IssuePriority) =>
  field.options.find((o) => o.level === level);

/**
 * A change to a task's fields and priority, one with the other: a priority of the project's own scale sets which of the
 * three it reads as, and one of the three (an older app, a tool) sets the first of the scale that reads as it, unless
 * the task already has one that does. `chosen`: the options picked, null for none.
 */
export function fieldChange(
  fields: readonly IssueFieldRow[],
  current: { values: Record<string, string>; priority: IssuePriority },
  chosen: Record<string, string | null> | undefined,
  priority: IssuePriority | undefined,
) {
  const values = { ...current.values };
  const changed: { field: IssueFieldRow; value: FieldOption | null }[] = [];
  let level = priority ?? current.priority;
  const put = (field: IssueFieldRow, value: FieldOption | null) => {
    if ((values[field.id] ?? null) === (value?.id ?? null)) return;
    if (value) values[field.id] = value.id;
    else delete values[field.id];
    changed.push({ field, value });
  };
  for (const [id, option] of Object.entries(chosen ?? {})) {
    const field = fields.find((f) => f.id === id && isChoice(f.kind));
    const value = option === null ? null : field?.options.find((o) => o.id === option);
    if (!field || value === undefined)
      throw new ValidationError("That option isn't one of this project's anymore", "issue_field.not_found");
    put(field, value);
    if (field.kind === "priority") level = value?.level ?? "normal";
  }
  const scale = fields.find((f) => f.kind === "priority");
  if (scale && priority && chosen?.[scale.id] === undefined) {
    const now = scale.options.find((o) => o.id === values[scale.id]);
    if (now?.level !== priority) put(scale, optionOfLevel(scale, priority) ?? null);
  }
  return { values, priority: level, changed };
}

/** A field as GitHub has it. */
export interface RemoteField {
  id: string;
  kind: FieldKind;
  name: string;
  options: FieldOption[];
}

/** Makes a shared project's fields GitHub's as they are now. Answers them by GitHub's id, and the ids it lost. */
export async function takeRemoteFields(tx: Executor, orgId: string, projectId: string, remote: RemoteField[]) {
  const where = and(eq(issueFields.orgId, orgId), eq(issueFields.projectId, projectId));
  const known = new Map((await tx.select().from(issueFields).where(where)).map((f) => [f.externalId, f]));
  const byRemote = new Map<string, IssueFieldRow>();
  let changed = false;
  for (const [position, { id, kind, name, options }] of remote.entries()) {
    const current = known.get(id);
    const values = { kind, name, options, position };
    if (
      current &&
      current.kind === kind &&
      current.name === name &&
      current.position === position &&
      Bun.deepEquals(current.options, options)
    ) {
      byRemote.set(id, current);
      continue;
    }
    const [row] = current
      ? await tx.update(issueFields).set(values).where(eq(issueFields.id, current.id)).returning()
      : await tx
          .insert(issueFields)
          .values({ orgId, projectId, externalId: id, ...values })
          .returning();
    if (row) byRemote.set(id, row);
    changed = true;
  }
  const gone = [...known.keys()].filter((id) => !byRemote.has(id));
  if (gone.length) {
    const kept = [...byRemote.values()].map((f) => f.id);
    await tx.delete(issueFields).where(and(where, kept.length ? notInArray(issueFields.id, kept) : undefined));
  }
  return { byRemote, gone, changed: changed || gone.length > 0 };
}

export async function fieldsForTask(db: Database, orgId: string, projectId: string | null) {
  return projectId ? projectFields(db, orgId, projectId) : [];
}
