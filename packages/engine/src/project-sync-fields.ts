import { and, type Executor, eq, inArray, schema } from "@agenteschat/db";
import type { IssuePriority, IssueStatus } from "./issues";

type Direction = "inbound" | "outbound" | "both" | "off";
type Field = { id: string; direction: Direction };
type Select = Field & { options: Record<string, string> };
export interface ProjectMappings {
  includeDrafts?: boolean;
  publishIssueState?: boolean;
  iteration?: string;
  description?: Direction;
  dueDate?: Field;
  priority?: Select;
  status?: Select;
  column?: Select;
  parent?: "inbound" | "both" | "off";
  assignees?: "inbound" | "both" | "off";
  labels?: { direction: Direction; byRepository: Record<string, Record<string, string>> };
  repositoryPolicy?: "local" | "required" | "draft";
  defaultDestination?: string;
}

export const selects = ["priority", "status", "column"] as const;
const priorities: IssuePriority[] = ["low", "normal", "high"];
const statuses: IssueStatus[] = ["todo", "in_progress", "in_review", "done", "canceled"];
export const validOption = (key: (typeof selects)[number], value: string) =>
  key === "column"
    ? /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)
    : (key === "priority" ? priorities : (statuses as string[])).includes(value);

export type Fields = Record<string, string | null>;
export const issueStateFor = (status: string) => (status === "done" || status === "canceled" ? "CLOSED" : "OPEN");
export function mappedTask(
  task: {
    title: string;
    description: string;
    dueDate: string | null;
    priority: string;
    status: string;
    columnId: string | null;
    labels: string[];
  },
  m: ProjectMappings,
  destination: string,
) {
  const fields: Fields = { title: task.title };
  if (destination && m.publishIssueState) fields.issueState = issueStateFor(task.status);
  if (m.description && m.description !== "off") fields.description = task.description;
  if (m.dueDate && m.dueDate.direction !== "off") fields.dueDate = task.dueDate;
  if (m.labels && m.labels.direction !== "off")
    for (const label of Object.keys(m.labels.byRepository[destination] ?? {}).sort())
      fields[`label:${label}`] = task.labels.includes(label) ? "1" : "0";
  for (const key of selects) {
    const opt = m[key];
    const value = key === "column" ? task.columnId : task[key];
    if (opt && opt.direction !== "off" && value && Object.hasOwn(opt.options, value)) fields[key] = value;
  }
  return fields;
}

export async function issueChanges(tx: Executor, orgId: string, values: Fields, prior: string[] = []) {
  const changes: {
    title?: string;
    description?: string;
    priority?: IssuePriority;
    status?: IssueStatus;
    columnId?: string | null;
    labels?: string[];
    dueDate?: string | null;
  } = {};
  if (values.column && validOption("column", values.column)) {
    const t = schema.issueColumns;
    const [column] = await tx
      .select()
      .from(t)
      .where(and(eq(t.orgId, orgId), eq(t.id, values.column)));
    if (!column) throw Error("project.stale");
    changes.columnId = column.id;
    changes.status = column.stage;
  }
  for (const [key, val] of Object.entries(values)) {
    if (!key.startsWith("label:")) continue;
    const label = key.slice(6),
      labels = changes.labels ?? prior;
    changes.labels = val === "1" ? [...new Set([...labels, label])] : labels.filter((l) => l !== label);
  }
  if (values.title) changes.title = values.title;
  if (typeof values.description === "string") changes.description = values.description;
  if (values.status && validOption("status", values.status)) {
    changes.status = values.status as IssueStatus;
    changes.columnId = null;
  }
  if (values.priority && validOption("priority", values.priority)) changes.priority = values.priority as IssuePriority;
  if (values.dueDate === null || (values.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(values.dueDate)))
    changes.dueDate = values.dueDate;
  return changes;
}

export function directions(m: ProjectMappings, destination: string): Record<string, Direction> {
  const labels: Record<string, Direction> = {};
  if (m.labels)
    for (const label of Object.keys(m.labels.byRepository[destination] ?? {}).sort())
      labels[`label:${label}`] = m.labels.direction;
  return {
    title: "both",
    // Inbound-only connections retain their original additive imports and row ownership.
    parent: destination && m.parent === "both" ? "both" : "off",
    assigneeIds: destination && m.assignees === "both" ? "both" : "off",
    issueState: destination && m.publishIssueState ? "outbound" : "off",
    column: m.column?.direction ?? "off",
    ...labels,
    description: m.description ?? "off",
    priority: m.priority?.direction ?? "off",
    status: m.status?.direction ?? "off",
    dueDate: m.dueDate?.direction ?? "off",
  } as const;
}

export function mappingKey(m: ProjectMappings) {
  return JSON.stringify([
    m.description,
    m.publishIssueState,
    m.iteration,
    m.includeDrafts,
    m.parent,
    m.assignees,
    m.defaultDestination,
    m.repositoryPolicy,
    m.labels?.direction,
    Object.entries(m.labels?.byRepository ?? {})
      .sort()
      .map(([repo, labels]) => [repo, Object.entries(labels).sort()]),
    ...(["dueDate", ...selects] as const).map((key) => {
      const field = m[key];
      return field
        ? [
            field.id,
            field.direction,
            "options" in field ? Object.entries(field.options as Record<string, string>).sort() : null,
          ]
        : null;
    }),
  ]);
}

/** Only exact, verified provider IDs are eligible. Never remove a local person or agent as a side effect. */
export async function verifiedProjectPeople(tx: Executor, orgId: string, people: string[]) {
  if (!people.length) return [];
  const { accounts, organizationMembers } = schema;
  const matches = await tx
    .select({ id: accounts.userId, external: accounts.accountId })
    .from(accounts)
    .innerJoin(
      organizationMembers,
      and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, accounts.userId)),
    )
    .where(and(eq(accounts.providerId, "github"), inArray(accounts.accountId, people)));
  const seen = new Set<string>();
  const duplicate = new Set<string>();
  for (const { external } of matches) {
    if (seen.has(external)) duplicate.add(external);
    seen.add(external);
  }
  return matches.filter((m) => !duplicate.has(m.external));
}

export function ownedProjectPeople(prior?: string | null): { id: string; external: string; person: string }[] {
  return prior ? JSON.parse(prior) : [];
}

/** Track only rows created by this connector. Replacing an assignee locally gives the row
 * a new UUID and permanently releases the replacement from remote removal. */
export async function importProjectPeople(
  tx: Executor,
  orgId: string,
  issueId: string,
  people: string[],
  complete: boolean,
  prior?: string | null,
) {
  const { issueAssignees: a } = schema;
  const unique = await verifiedProjectPeople(tx, orgId, people);
  const owned = ownedProjectPeople(prior);
  const next: typeof owned = [];
  let changed = false;
  for (const row of owned) {
    if (complete && !people.includes(row.external)) {
      const removed = await tx
        .delete(a)
        .where(
          and(
            eq(a.orgId, orgId),
            eq(a.issueId, issueId),
            eq(a.assigneeType, "person"),
            eq(a.assigneeId, row.person),
            eq(a.id, row.id),
          ),
        )
        .returning({ id: a.id });
      if (removed.length) changed = true;
    } else next.push(row);
  }
  if (unique.length) {
    const added = await tx
      .insert(a)
      .values(unique.map((m, i) => ({ orgId, issueId, assigneeType: "person", assigneeId: m.id, position: i + 100 })))
      .onConflictDoNothing()
      .returning({ id: a.id, person: a.assigneeId });
    if (added.length) changed = true;
    for (const row of added) {
      const identities = unique.filter((m) => m.id === row.person);
      if (identities.length === 1 && identities[0]) {
        // A new row for the same person proves the previous UUID can no longer be live.
        const previous = next.findIndex((entry) => entry.person === row.person);
        if (previous >= 0) next.splice(previous, 1);
        next.push({ ...row, external: identities[0].external });
      }
    }
  }
  return { owned: JSON.stringify(next), changed };
}
