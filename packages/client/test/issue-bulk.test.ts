import { describe, expect, test } from "bun:test";
import type { Issue, ProjectField, ProjectSprints } from "../src/api/types";
import type { BulkChange } from "../src/lib/bulk-issues";
import { bulkSteps, markOf, nextMark, putBack } from "../src/lib/issue-bulk";

const SCALE: ProjectField = {
  id: "scale",
  kind: "priority",
  name: "Priority",
  options: [
    { id: "p0", name: "P0", color: "rose", level: "high" },
    { id: "p1", name: "P1", color: "amber", level: "normal" },
  ],
};
const AREA: ProjectField = {
  id: "area",
  kind: "select",
  name: "Area",
  options: [{ id: "web", name: "Web", color: "green" }],
};
const plan = (projectId: string, over: Partial<ProjectSprints> = {}): ProjectSprints => ({
  projectId,
  sprints: [],
  unplannedColumns: [],
  github: null,
  ...over,
});
const S1 = { id: "s1", name: "Sprint 1", startDate: "2026-01-05", days: 7 };
const project = (id: string) => ({ id, name: id, color: "teal", archived: false });
const task = (id: string, over: Partial<Issue> = {}) =>
  ({
    id,
    number: 1,
    status: "todo",
    columnId: "c1",
    boardRank: 7,
    priority: "normal",
    project: null,
    sprint: null,
    fields: [],
    assignees: [],
    labels: [],
    dueDate: null,
    ...over,
  }) as Issue;
const ada = { type: "agent", id: "ada" } as const;
const ana = { type: "person", id: "ana" } as const;
const lodi = { type: "agent", id: "lodi" } as const;
const patches = (steps: ReturnType<typeof bulkSteps>) => steps.map((s) => [s.write.id, s.write.patch]);
const backs = (steps: ReturnType<typeof bulkSteps>) => steps.map((s) => s.back.patch);

const ADA: BulkChange = { type: "assignee", who: ada, add: true };

describe("a box for all the tasks", () => {
  test("on when every task has it, off when none does, mixed otherwise", () => {
    expect([markOf(2, 2), markOf(1, 2), markOf(0, 2)]).toEqual([true, "indeterminate", false]);
  });
  test("a mixed one goes through all, none and back to leaving each as it is; a plain one just toggles", () => {
    expect(nextMark("indeterminate", "indeterminate")).toBe(true);
    expect(nextMark("indeterminate", true)).toBe(false);
    expect(nextMark("indeterminate", false)).toBe("indeterminate");
    expect([nextMark(true, true), nextMark(true, false), nextMark(false, false)]).toEqual([false, true, true]);
  });
});

describe("what each task is sent, and what undoes it", () => {
  test("people put on and taken off together go in one save, everyone else staying", () => {
    const issues = [task("1", { assignees: [ana, lodi] }), task("2", { assignees: [ada] })];
    const steps = bulkSteps(issues, [ADA, { type: "assignee", who: ana, add: false }], [], 0);
    expect(patches(steps)).toEqual([["1", { assignees: [lodi, ada] }]]);
    expect(backs(steps)).toEqual([{ assignees: [ana, lodi] }]);
  });
  test("so do labels, and a task with as many as it holds takes no other", () => {
    const full = Array.from({ length: 20 }, (_, n) => `l${n}`);
    const marks: BulkChange[] = [
      { type: "label", label: "bug", add: true },
      { type: "label", label: "ops", add: false },
    ];
    const steps = bulkSteps([task("1", { labels: full }), task("2", { labels: ["ops", "web"] })], marks, [], 0);
    expect(patches(steps)).toEqual([["2", { labels: ["web", "bug"] }]]);
    expect(backs(steps)).toEqual([{ labels: ["ops", "web"] }]);
  });
  test("a column takes them on top in the order on screen, and gives each its own column and place back", () => {
    const issues = [task("1"), task("2", { columnId: "c2" }), task("3", { columnId: null, status: "done" })];
    const steps = bulkSteps(issues, [{ type: "column", column: { id: "c2", stage: "todo" } }], [], 1000);
    expect(patches(steps)).toEqual([
      ["1", { columnId: "c2", boardRank: -1000 }],
      ["3", { columnId: "c2", boardRank: -998 }],
    ]);
    expect(backs(steps)).toEqual([
      { columnId: "c1", boardRank: 7 },
      { status: "done", boardRank: 7 },
    ]);
  });
  test("a level goes back to the option its project's scale had", () => {
    const own = { id: "scale", kind: "priority" as const, name: "Priority", value: SCALE.options[1] as never };
    const issues = [task("1", { project: project("p"), fields: [own] }), task("2")];
    const steps = bulkSteps(issues, [{ type: "priority", priority: "high" }], [plan("p", { fields: [SCALE] })], 0);
    expect(patches(steps)).toEqual([
      ["1", { priority: "high" }],
      ["2", { priority: "high" }],
    ]);
    expect(backs(steps)).toEqual([{ fields: { scale: "p1" } }, { priority: "normal" }]);
  });
  test("a project's own field goes only to the tasks that have it", () => {
    const issues = [task("1", { project: project("p") }), task("2")];
    const steps = bulkSteps(
      issues,
      [{ type: "field", field: AREA, option: "web" }],
      [plan("p", { fields: [AREA] })],
      0,
    );
    expect(patches(steps)).toEqual([["1", { fields: { area: "web" } }]]);
    expect(backs(steps)).toEqual([{ fields: { area: null } }]);
  });
  test("moved to another project and back, a task has its sprint and its fields again", () => {
    const own = { id: "area", kind: "select" as const, name: "Area", value: AREA.options[0] as never };
    const was = task("1", { project: project("p"), sprint: S1, fields: [own] });
    const [step] = bulkSteps([was], [{ type: "project", projectId: null }], [], 0);
    expect(step?.write.patch).toEqual({ projectId: null });
    expect(step?.back.patch).toEqual({ projectId: "p", sprintId: "s1", fields: { area: "web" } });
    expect(step?.back.shown).toEqual({ project: was.project, sprint: S1, priority: "normal", fields: [own] });
  });
  test("a sprint and a date: only the ones that differ, each back to its own", () => {
    const issues = [task("1", { sprint: S1, dueDate: "2026-01-02" }), task("2")];
    expect(backs(bulkSteps(issues, [{ type: "sprint", sprintId: null }], [], 0))).toEqual([{ sprintId: "s1" }]);
    expect(backs(bulkSteps(issues, [{ type: "due", dueDate: "2026-01-02" }], [], 0))).toEqual([{ dueDate: null }]);
  });
});

test("the ones that failed are as they were, in their places, and the rest as they are now", () => {
  const [a, b, c] = [task("a"), task("b"), task("c")];
  const changed = { ...a, labels: ["new"] };
  const late = task("d");
  // b was refused its deletion, c was deleted, d came meanwhile.
  expect(putBack([late, changed], [a, b, c], new Set(["b"]))).toEqual([late, changed, b]);
});
