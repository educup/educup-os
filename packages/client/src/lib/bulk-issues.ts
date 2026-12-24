import type {
  Actor,
  Issue,
  IssueColumn,
  IssuePatch,
  IssuePriority,
  IssueSprintRef,
  IssueStatus,
  ProjectField,
  ProjectSprints,
} from "../api/types";
import { ownPriority, priorityScale } from "./issue-fields";

/** How many saves of one change go out at a time: a hundred tasks never make a hundred requests at once. */
export const BULK_LIMIT = 4;
/** As many labels as a task holds (mirror of `cleanLabels`, packages/engine/src/issues.ts). */
export const TASK_LABELS_MAX = 20;

/** One change made to several tasks. People and labels are added or taken off, never a list put in place of each one's. */
export type BulkChange =
  | { type: "column"; column: Pick<IssueColumn, "id" | "stage"> }
  | { type: "status"; status: IssueStatus }
  | { type: "priority"; priority: IssuePriority }
  /** One of a project's own fields, its scale included: only that project's tasks have it. */
  | { type: "field"; field: Pick<ProjectField, "id">; option: string | null }
  | { type: "sprint"; sprintId: string | null }
  /** `may`: whether they may have a task, as the server refuses someone who can't see it. Asked only to add. */
  | { type: "assignee"; who: Actor; add: boolean; may?: (issue: Issue) => boolean }
  | { type: "label"; label: string; add: boolean }
  | { type: "due"; dueDate: string | null }
  | { type: "project"; projectId: string | null };

const same = (a: Pick<Actor, "type" | "id">, b: Pick<Actor, "type" | "id">) => a.type === b.type && a.id === b.id;
const planOf = (issue: Pick<Issue, "project">, plans: readonly ProjectSprints[]) =>
  plans.find((p) => p.projectId === issue.project?.id);

/** What a change saves on one task: its patch, `same` when the task is like that already, null when it can't take it. */
export function bulkPatch(
  issue: Issue,
  change: BulkChange,
  plans: readonly ProjectSprints[],
): IssuePatch | "same" | null {
  const plan = planOf(issue, plans);
  switch (change.type) {
    case "column":
      return issue.columnId === change.column.id && issue.status === change.column.stage
        ? "same"
        : { columnId: change.column.id };
    case "status":
      return issue.status === change.status ? "same" : { status: change.status };
    case "priority": {
      // On the project's own scale the server takes the first option that reads as the level.
      const now = priorityScale(plan?.fields) ? ownPriority(issue)?.level : issue.priority;
      return now === change.priority ? "same" : { priority: change.priority };
    }
    case "field": {
      const field = plan?.fields?.find((f) => f.id === change.field.id);
      if (!field || (change.option !== null && !field.options.some((o) => o.id === change.option))) return null;
      const now = issue.fields?.find((f) => f.id === field.id)?.value.id ?? null;
      return now === change.option ? "same" : { fields: { [field.id]: change.option } };
    }
    case "sprint": {
      const has =
        change.sprintId === null
          ? Boolean(issue.sprint || plan?.sprints.length)
          : plan?.sprints.some((s) => s.id === change.sprintId);
      if (!has) return null;
      return (issue.sprint?.id ?? null) === change.sprintId ? "same" : { sprintId: change.sprintId };
    }
    case "assignee": {
      const on = issue.assignees.some((a) => same(a, change.who));
      if (on === change.add) return "same";
      if (change.add && change.may?.(issue) === false) return null;
      return {
        assignees: change.add ? [...issue.assignees, change.who] : issue.assignees.filter((a) => !same(a, change.who)),
      };
    }
    case "label": {
      const label = change.label.toLowerCase();
      const on = issue.labels.some((l) => l.toLowerCase() === label);
      if (on === change.add) return "same";
      if (change.add && issue.labels.length >= TASK_LABELS_MAX) return null;
      return { labels: change.add ? [...issue.labels, label] : issue.labels.filter((l) => l.toLowerCase() !== label) };
    }
    case "due":
      return issue.dueDate === change.dueDate ? "same" : { dueDate: change.dueDate };
    case "project":
      return (issue.project?.id ?? null) === change.projectId ? "same" : { projectId: change.projectId };
  }
}

export interface BulkResult<T> {
  /** Saved now. */
  sent: T[];
  /** Like that already: nothing to save. */
  same: T[];
  /** They can't take it (another project's sprint, someone who doesn't see them). */
  skipped: T[];
  failed: { item: T; error: unknown }[];
}

/** Runs `send` on each item, `limit` at a time; one that fails never stops the others. */
export async function runBulk<T>(
  items: readonly T[],
  send: (item: T) => Promise<unknown>,
  limit = BULK_LIMIT,
): Promise<Pick<BulkResult<T>, "sent" | "failed">> {
  const errors = new Map<number, unknown>();
  let next = 0;
  const work = async () => {
    while (next < items.length) {
      const at = next++;
      try {
        await send(items[at] as T);
      } catch (error) {
        errors.set(at, error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, work));
  return {
    sent: items.filter((_, at) => !errors.has(at)),
    failed: items.flatMap((item, at) => (errors.has(at) ? [{ item, error: errors.get(at) }] : [])),
  };
}

/** One change to several tasks: each saves only what is its own, a few at a time. */
export async function bulkIssues(
  issues: readonly Issue[],
  change: BulkChange,
  plans: readonly ProjectSprints[],
  save: (issue: Issue, patch: IssuePatch) => Promise<unknown>,
  limit = BULK_LIMIT,
): Promise<BulkResult<Issue>> {
  const patches = new Map(issues.map((i) => [i, bulkPatch(i, change, plans)]));
  const of = (kind: "same" | null) => issues.filter((i) => patches.get(i) === kind);
  const changed = issues.filter((i) => typeof patches.get(i) === "object" && patches.get(i) !== null);
  const ran = await runBulk(changed, (i) => save(i, patches.get(i) as IssuePatch), limit);
  return { ...ran, same: of("same"), skipped: of(null) };
}

/**
 * What to tell the person once it ran, the failures first: how many failed, in how many of all it holds now when some
 * couldn't take it, how many changed, or that nothing had to.
 */
export function bulkOutcome(r: BulkResult<unknown>): {
  kind: "failed" | "partly" | "changed" | "nothing";
  count: number;
  total: number;
} {
  const total = r.sent.length + r.same.length + r.skipped.length + r.failed.length;
  if (r.failed.length > 0) return { kind: "failed", count: r.failed.length, total };
  if (r.skipped.length > 0) return { kind: "partly", count: r.sent.length + r.same.length, total };
  return { kind: r.sent.length > 0 ? "changed" : "nothing", count: r.sent.length, total };
}

/** The value every one of them has; undefined when they differ (a picker then checks none). */
export function commonOf<T, V extends string | null>(items: readonly T[], value: (item: T) => V): V | undefined {
  const [first, ...rest] = items.map(value);
  return first !== undefined && rest.every((v) => v === first) ? first : undefined;
}

/** Who has any of them, with how many each: who can be taken off. */
export function assigneeCounts(issues: readonly Pick<Issue, "assignees">[]) {
  const counts = new Map<string, { who: Actor; count: number }>();
  for (const who of issues.flatMap((i) => i.assignees)) {
    const key = `${who.type}:${who.id}`;
    counts.set(key, { who, count: (counts.get(key)?.count ?? 0) + 1 });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count);
}

/** The labels any of them has, with how many each. */
export function labelCounts(issues: readonly Pick<Issue, "labels">[]) {
  const counts = new Map<string, number>();
  for (const l of issues.flatMap((i) => [...new Set(i.labels.map((x) => x.toLowerCase()))]))
    counts.set(l, (counts.get(l) ?? 0) + 1);
  return [...counts].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);
}

/** The projects of these tasks, each once, with what `of` finds in its plan; the ones where it finds nothing left out. */
function perProject<V>(
  issues: readonly Issue[],
  plans: readonly ProjectSprints[],
  of: (p: ProjectSprints) => V | null,
) {
  const projects = new Map(issues.flatMap((i) => (i.project ? [[i.project.id, i.project] as const] : [])));
  return [...projects.values()].flatMap((project) => {
    const plan = plans.find((p) => p.projectId === project.id);
    const found = plan ? of(plan) : null;
    return found === null ? [] : [{ project, found }];
  });
}

/** The sprints these tasks can go in, by project. */
export const bulkSprints = (issues: readonly Issue[], plans: readonly ProjectSprints[]) =>
  perProject<IssueSprintRef[]>(issues, plans, (p) => (p.sprints.length > 0 ? p.sprints : null)).map((x) => ({
    project: x.project,
    sprints: x.found,
  }));

/**
 * The priorities to offer: the projects' own scales, and the workspace's three (`levels`), which every task takes,
 * unless all of them are on one scale.
 */
export function bulkPriorities(issues: readonly Issue[], plans: readonly ProjectSprints[]) {
  const scales = perProject<ProjectField>(issues, plans, (p) => priorityScale(p.fields) ?? null).map((x) => ({
    project: x.project,
    scale: x.found,
  }));
  const [only] = scales;
  return { scales, levels: scales.length !== 1 || issues.some((i) => i.project?.id !== only?.project.id) };
}
