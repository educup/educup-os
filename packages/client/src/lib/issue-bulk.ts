import type { Issue, IssuePatch, ProjectSprints } from "../api/types";
import { type BulkChange, bulkPatch } from "./bulk-issues";
import { priorityScale } from "./issue-fields";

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

/** A box for all the tasks: every one has it, none does, or only some (which each keeps as it is). */
export type BulkMark = boolean | "indeterminate";
export const markOf = (count: number, total: number): BulkMark =>
  count === 0 ? false : count === total ? true : "indeterminate";

/** The next mark of a box pressed: one that started mixed goes through all, none, and back to each as it is. */
export function nextMark(was: BulkMark, now: BulkMark): BulkMark {
  if (now === "indeterminate") return true;
  if (now) return false;
  return was === "indeterminate" ? was : true;
}

/** Several changes to one task as one save (people or labels marked together), or null when nothing changes. */
function patchOf(issue: Issue, changes: readonly BulkChange[], plans: readonly ProjectSprints[]): IssuePatch | null {
  let all: IssuePatch = {};
  for (const change of changes) {
    const patch = bulkPatch({ ...issue, ...(all as Partial<Issue>) }, change, plans);
    if (patch && patch !== "same") all = { ...all, ...patch };
  }
  return Object.keys(all).length > 0 ? all : null;
}

/**
 * What puts a task back as it was before `patch`. A project takes its sprint and its fields with it, and they come back
 * with it; a level goes back to the option its project's own scale had.
 */
function backOf(i: Issue, patch: IssuePatch, plans: readonly ProjectSprints[]): Omit<BulkWrite, "id"> {
  const back: IssuePatch = {};
  const shown: Partial<Issue> = {};
  const optionOf = (id: string) => i.fields?.find((f) => f.id === id)?.value.id ?? null;
  const scale = priorityScale(plans.find((p) => p.projectId === i.project?.id)?.fields);
  if (patch.columnId !== undefined || patch.status !== undefined) {
    Object.assign(back, i.columnId ? { columnId: i.columnId } : { status: i.status }, { boardRank: i.boardRank });
    Object.assign(shown, { columnId: i.columnId, status: i.status, boardRank: i.boardRank });
  }
  for (const key of ["assignees", "labels", "dueDate"] as const)
    if (patch[key] !== undefined) {
      Object.assign(back, { [key]: i[key] });
      Object.assign(shown, { [key]: i[key] });
    }
  if (patch.priority && !scale) back.priority = i.priority;
  const fields = patch.projectId !== undefined ? (i.fields ?? []).map((f) => f.id) : Object.keys(patch.fields ?? {});
  if (patch.priority && scale) fields.push(scale.id);
  if (fields.length > 0) back.fields = Object.fromEntries(fields.map((id) => [id, optionOf(id)]));
  if (patch.priority || patch.fields || patch.projectId !== undefined)
    Object.assign(shown, { priority: i.priority, fields: i.fields });
  if (patch.projectId !== undefined) {
    back.projectId = i.project?.id ?? null;
    shown.project = i.project;
  }
  if (patch.sprintId !== undefined || (patch.projectId !== undefined && i.sprint)) back.sprintId = i.sprint?.id ?? null;
  if (patch.sprintId !== undefined || patch.projectId !== undefined) shown.sprint = i.sprint;
  return { patch: back, shown };
}

/**
 * What each task is sent, and what undoes it: nothing for the ones already so and the ones that can't take it. `now`:
 * the top of a column, where they go in the order they have on screen.
 */
export function bulkSteps(
  issues: readonly Issue[],
  changes: readonly BulkChange[],
  plans: readonly ProjectSprints[],
  now: number,
): BulkStep[] {
  return issues.flatMap((i, n) => {
    const patch = patchOf(i, changes, plans);
    if (!patch) return [];
    if (patch.columnId) patch.boardRank = n - now;
    return [{ write: { id: i.id, patch }, back: { id: i.id, ...backOf(i, patch, plans) } }];
  });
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
