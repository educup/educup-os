import { and, type Executor, eq, inArray, schema } from "@agenteschat/db";
import type { IssuePriority, IssueStatus } from "./issues";

type Direction = "inbound" | "outbound" | "both" | "off";
type Field = { id: string; direction: Direction };
type Select = Field & { options: Record<string, string> };
export interface ProjectMappings {
  includeDrafts?: boolean;
  description?: Direction;
  dueDate?: Field;
  priority?: Select;
  status?: Select;
  column?: Select;
  parent?: "inbound" | "off";
  assignees?: "inbound" | "off";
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
export async function importProjectPeople(tx: Executor, orgId: string, issueId: string, people: string[]) {
  if (!people.length) return;
  const { accounts, organizationMembers, issueAssignees } = schema;
  const matches = await tx
    .select({ id: accounts.userId, external: accounts.accountId })
    .from(accounts)
    .innerJoin(
      organizationMembers,
      and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, accounts.userId)),
    )
    .where(and(eq(accounts.providerId, "github"), inArray(accounts.accountId, people)));
  const unique = matches.filter((m) => matches.filter((n) => n.external === m.external).length === 1);
  if (!unique.length) return;
  await tx
    .insert(issueAssignees)
    .values(unique.map((m, i) => ({ orgId, issueId, assigneeType: "person", assigneeId: m.id, position: i + 100 })))
    .onConflictDoNothing();
}
