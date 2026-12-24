import type { Actor, Issue, IssuePatch, IssuePriority, ProjectField, ProjectSprints } from "../api/types";
import { LABELS_MAX, priorityScale } from "./issue-fields";

/** How many of a bulk change's requests go at a time. */
export const BULK_AT_ONCE = 4;

/** One change to all the picked tasks. */
export type BulkChange =
  | { kind: "column"; columnId: string }
  /** Who is put on them (true) and taken off them (false): whoever else a task has stays. */
  | { kind: "assignees"; marks: ReadonlyMap<string, boolean> }
  | { kind: "labels"; marks: ReadonlyMap<string, boolean> }
  /** On the workspace's three levels, whatever scale each task's project has. */
  | { kind: "priority"; priority: IssuePriority }
  /** One of a project's own fields, its priority scale too. */
  | { kind: "field"; fieldId: string; optionId: string | null }
  | { kind: "sprint"; sprintId: string | null }
  | { kind: "due"; dueDate: string | null }
  | { kind: "project"; projectId: string | null };

/** What one task is sent. No patch: it is deleted. `shown`: how it reads at once, where the patch alone can't tell. */
export interface BulkWrite {
  id: string;
  patch: IssuePatch | null;
  shown?: Partial<Issue>;
}
/** What a change sends one task, and what puts it back as it was. */
export interface BulkStep {
  write: BulkWrite;
  back: BulkWrite;
}

export const assigneeKey = (a: Actor) => `${a.type}:${a.id}`;
const assigneeOf = (key: string): Actor => {
  const at = key.indexOf(":");
  return { type: key.slice(0, at) as Actor["type"], id: key.slice(at + 1) };
};

/** Whether every task has `key`, none has it, or only some do. */
export function markOf(lists: readonly (readonly string[])[], key: string): boolean | "indeterminate" {
  const having = lists.filter((l) => l.includes(key)).length;
  return having === 0 ? false : having === lists.length ? true : "indeterminate";
}

/** The next mark of a box pressed: a mixed one goes through all, none, and back to leaving each task as it is. */
export function nextMark(was: boolean | "indeterminate", now: boolean | "indeterminate"): boolean | "indeterminate" {
  if (now === "indeterminate") return true;
  if (now) return false;
  return was === "indeterminate" ? was : true;
}

/** A task's list with the marks on it: the ones it keeps in their order, the ones put on after them. */
export function withMarks(list: readonly string[], marks: ReadonlyMap<string, boolean>): string[] {
  const kept = list.filter((k) => marks.get(k) !== false);
  return [...kept, ...[...marks].filter(([k, on]) => on && !list.includes(k)).map(([k]) => k)];
}
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((k, n) => k === b[n]);

/** The one value they all have; undefined when they differ. */
export function commonOf<T>(issues: readonly Issue[], of: (issue: Issue) => T): T | undefined {
  const [first, ...rest] = issues.map(of);
  return rest.every((v) => v === first) ? first : undefined;
}

/**
 * The picked tasks a field of their project's own can change (a sprint, "Area"): the ones whose project has it, when
 * that is one project. Null when none has it, or several do, each with choices of its own.
 */
export function sharedPlan(
  issues: readonly Issue[],
  plans: readonly ProjectSprints[],
  has: (plan: ProjectSprints) => boolean,
) {
  const held = new Set(issues.map((i) => i.project?.id));
  const [plan, ...others] = plans.filter((p) => held.has(p.projectId) && has(p));
  if (!plan || others.length > 0) return null;
  return { plan, issues: issues.filter((i) => i.project?.id === plan.projectId) };
}

/** The priority scale every picked task is on; null when any is on another, or on the workspace's three. */
export function sharedScale(issues: readonly Issue[], plans: readonly ProjectSprints[]): ProjectField | null {
  const shared = sharedPlan(issues, plans, (p) => priorityScale(p.fields) !== undefined);
  return shared?.issues.length === issues.length ? (priorityScale(shared.plan.fields) ?? null) : null;
}

/**
 * What each task is sent for a change, and what undoes it: nothing for the ones that already have it. `now`: the top
 * of a column, where the tasks go in the order they were picked in on screen.
 */
export function bulkSteps(
  issues: readonly Issue[],
  change: BulkChange,
  plans: readonly ProjectSprints[],
  now: number,
): BulkStep[] {
  return issues.flatMap((i, n) => {
    const step = stepOf(i, change, plans, n - now);
    return step
      ? [{ write: { id: i.id, patch: step.patch }, back: { id: i.id, patch: step.back, shown: step.was } }]
      : [];
  });
}

interface Step {
  patch: IssuePatch;
  back: IssuePatch;
  was: Partial<Issue>;
}

function stepOf(i: Issue, change: BulkChange, plans: readonly ProjectSprints[], rank: number): Step | null {
  const fields = plans.find((p) => p.projectId === i.project?.id)?.fields;
  const optionIn = (id: string) => i.fields?.find((f) => f.id === id)?.value.id ?? null;
  const wasRated = { priority: i.priority, fields: i.fields };
  switch (change.kind) {
    case "column": {
      if (i.columnId === change.columnId) return null;
      const { columnId, status, boardRank } = i;
      return {
        patch: { columnId: change.columnId, boardRank: rank },
        back: { ...(columnId ? { columnId } : { status }), boardRank },
        was: { columnId, status, boardRank },
      };
    }
    case "assignees": {
      const had = i.assignees.map(assigneeKey);
      const next = withMarks(had, change.marks);
      if (same(had, next)) return null;
      const was = { assignees: i.assignees };
      return { patch: { assignees: next.map(assigneeOf) }, back: was, was };
    }
    case "labels": {
      const next = withMarks(i.labels, change.marks).slice(0, LABELS_MAX);
      if (same(i.labels, next)) return null;
      const was = { labels: i.labels };
      return { patch: { labels: next }, back: was, was };
    }
    case "priority": {
      const scale = priorityScale(fields);
      const own = scale ? optionIn(scale.id) : null;
      if (i.priority === change.priority && (!scale || own)) return null;
      return {
        patch: { priority: change.priority },
        back: scale ? { fields: { [scale.id]: own } } : { priority: i.priority },
        was: wasRated,
      };
    }
    case "field": {
      const own = optionIn(change.fieldId);
      if (!fields?.some((f) => f.id === change.fieldId) || own === change.optionId) return null;
      return {
        patch: { fields: { [change.fieldId]: change.optionId } },
        back: { fields: { [change.fieldId]: own } },
        was: wasRated,
      };
    }
    case "sprint": {
      const sprintId = i.sprint?.id ?? null;
      if (sprintId === change.sprintId) return null;
      return { patch: { sprintId: change.sprintId }, back: { sprintId }, was: { sprint: i.sprint } };
    }
    case "due": {
      if (i.dueDate === change.dueDate) return null;
      const was = { dueDate: i.dueDate };
      return { patch: { dueDate: change.dueDate }, back: was, was };
    }
    case "project": {
      const projectId = i.project?.id ?? null;
      if (projectId === change.projectId) return null;
      // Its sprint and its fields are its project's: they stay behind, and come back with it.
      return {
        patch: { projectId: change.projectId },
        back: {
          projectId,
          ...(i.sprint ? { sprintId: i.sprint.id } : {}),
          ...(i.fields?.length ? { fields: Object.fromEntries(i.fields.map((f) => [f.id, f.value.id])) } : {}),
        },
        was: { project: i.project, sprint: i.sprint, ...wasRated },
      };
    }
  }
}

/** The items that failed, with why: every one is tried, `atOnce` at a time, in their order. */
export async function inPool<T>(items: readonly T[], atOnce: number, run: (item: T) => Promise<unknown>) {
  const failed: { item: T; error: unknown }[] = [];
  let next = 0;
  const worker = async () => {
    for (let item = items[next++]; item !== undefined; item = items[next++]) {
      const it = item;
      await run(it).catch((error: unknown) => failed.push({ item: it, error }));
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, worker));
  return failed;
}

/** A list with some of its tasks as they were in `before`, in their places there; the rest as they are now. */
export function putBack(now: readonly Issue[], before: readonly Issue[], ids: ReadonlySet<string>): Issue[] {
  const current = new Map(now.map((i) => [i.id, i]));
  const known = new Set(before.map((i) => i.id));
  return [
    ...now.filter((i) => !known.has(i.id)),
    ...before.flatMap((i) => (ids.has(i.id) ? [i] : (current.get(i.id) ?? []))),
  ];
}
