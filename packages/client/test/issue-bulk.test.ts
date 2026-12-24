import { describe, expect, test } from "bun:test";
import type { Issue, ProjectField, ProjectSprints } from "../src/api/types";
import {
  bulkSteps,
  commonOf,
  inPool,
  markOf,
  nextMark,
  putBack,
  sharedPlan,
  sharedScale,
  withMarks,
} from "../src/lib/issue-bulk";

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
const patches = (steps: ReturnType<typeof bulkSteps>) => steps.map((s) => [s.write.id, s.write.patch]);
const backs = (steps: ReturnType<typeof bulkSteps>) => steps.map((s) => s.back.patch);

describe("marks", () => {
  test("a box is on when every task has it, off when none does, mixed otherwise", () => {
    const lists = [["a", "b"], ["a"]];
    expect([markOf(lists, "a"), markOf(lists, "b"), markOf(lists, "c")]).toEqual([true, "indeterminate", false]);
  });
  test("a mixed box goes through all, none and back to leaving each as it is; a plain one just toggles", () => {
    expect(nextMark("indeterminate", "indeterminate")).toBe(true);
    expect(nextMark("indeterminate", true)).toBe(false);
    expect(nextMark("indeterminate", false)).toBe("indeterminate");
    expect([nextMark(true, true), nextMark(true, false), nextMark(false, false)]).toEqual([false, true, true]);
  });
  test("a list keeps its order and what no mark names", () => {
    const marks = new Map([
      ["b", false],
      ["d", true],
      ["a", true],
    ]);
    expect(withMarks(["a", "b", "c"], marks)).toEqual(["a", "c", "d"]);
  });
});

describe("what each task is sent", () => {
  test("someone put on and someone taken off leave everyone else, and a task already so is sent nothing", () => {
    const issues = [
      task("1", { assignees: [ana] }),
      task("2", { assignees: [ada] }),
      task("3", { assignees: [ana, ada] }),
    ];
    const marks = new Map([["agent:ada", true]]);
    const steps = bulkSteps(issues, { kind: "assignees", marks }, [], 0);
    expect(patches(steps)).toEqual([["1", { assignees: [ana, ada] }]]);
    expect(backs(steps)).toEqual([{ assignees: [ana] }]);
    const off = bulkSteps(issues, { kind: "assignees", marks: new Map([["agent:ada", false]]) }, [], 0);
    expect(patches(off)).toEqual([
      ["2", { assignees: [] }],
      ["3", { assignees: [ana] }],
    ]);
  });
  test("a task with as many labels as it holds takes no other", () => {
    const full = Array.from({ length: 20 }, (_, n) => `l${n}`);
    const marks = new Map([["bug", true]]);
    const steps = bulkSteps([task("1", { labels: full }), task("2")], { kind: "labels", marks }, [], 0);
    expect(patches(steps)).toEqual([["2", { labels: ["bug"] }]]);
  });
  test("a column takes them on top in the order on screen; undo gives each its column and place back", () => {
    const steps = bulkSteps(
      [task("1"), task("2", { columnId: "c2" }), task("3", { columnId: null, status: "done" })],
      { kind: "column", columnId: "c2" },
      [],
      1000,
    );
    expect(patches(steps)).toEqual([
      ["1", { columnId: "c2", boardRank: -1000 }],
      ["3", { columnId: "c2", boardRank: -998 }],
    ]);
    expect(backs(steps)).toEqual([
      { columnId: "c1", boardRank: 7 },
      { status: "done", boardRank: 7 },
    ]);
  });
  test("a level is undone on the scale the task's project has", () => {
    const own = { id: "scale", kind: "priority" as const, name: "Priority", value: SCALE.options[1] as never };
    const issues = [task("1", { project: project("p"), fields: [own] }), task("2")];
    const steps = bulkSteps(issues, { kind: "priority", priority: "high" }, [plan("p", { fields: [SCALE] })], 0);
    expect(patches(steps)).toEqual([
      ["1", { priority: "high" }],
      ["2", { priority: "high" }],
    ]);
    expect(backs(steps)).toEqual([{ fields: { scale: "p1" } }, { priority: "normal" }]);
  });
  test("a project's own field is sent only to the tasks that have it", () => {
    const issues = [task("1", { project: project("p") }), task("2")];
    const change = { kind: "field", fieldId: "area", optionId: "web" } as const;
    const steps = bulkSteps(issues, change, [plan("p", { fields: [AREA] })], 0);
    expect(patches(steps)).toEqual([["1", { fields: { area: "web" } }]]);
    expect(backs(steps)).toEqual([{ fields: { area: null } }]);
  });
  test("moved to another project and back, a task has its sprint and its fields again", () => {
    const own = { id: "area", kind: "select" as const, name: "Area", value: AREA.options[0] as never };
    const was = task("1", { project: project("p"), sprint: S1, fields: [own] });
    const [step] = bulkSteps([was], { kind: "project", projectId: null }, [], 0);
    expect(step?.write.patch).toEqual({ projectId: null });
    expect(step?.back.patch).toEqual({ projectId: "p", sprintId: "s1", fields: { area: "web" } });
    expect(step?.back.shown).toEqual({ project: was.project, sprint: S1, priority: "normal", fields: [own] });
  });
  test("a sprint and a date: only the ones that differ, each undone to its own", () => {
    const issues = [task("1", { sprint: S1, dueDate: "2026-01-02" }), task("2")];
    expect(backs(bulkSteps(issues, { kind: "sprint", sprintId: null }, [], 0))).toEqual([{ sprintId: "s1" }]);
    expect(backs(bulkSteps(issues, { kind: "due", dueDate: "2026-01-02" }, [], 0))).toEqual([{ dueDate: null }]);
  });
});

describe("what the tasks share", () => {
  const plans = [plan("p", { sprints: [S1], fields: [SCALE] }), plan("q", { sprints: [S1] }), plan("r")];
  const inP = task("1", { project: project("p") });
  const inQ = task("2", { project: project("q") });
  const inR = task("3", { project: project("r") });
  const planned = (p: ProjectSprints) => p.sprints.length > 0;
  test("a field of one project is offered to its own tasks; of two, to none", () => {
    expect(sharedPlan([inP, inR, task("4")], plans, planned)?.issues).toEqual([inP]);
    expect(sharedPlan([inP, inQ], plans, planned)).toBeNull();
    expect(sharedPlan([inR], plans, planned)).toBeNull();
  });
  test("a priority scale only when all are on it", () => {
    expect(sharedScale([inP], plans)?.id).toBe("scale");
    expect(sharedScale([inP, inR], plans)).toBeNull();
  });
  test("the one value they all have, or none", () => {
    expect(commonOf([inP, inR], (i) => i.priority)).toBe("normal");
    expect(commonOf([inP, inR], (i) => i.project?.id)).toBeUndefined();
  });
});

describe("saving them", () => {
  test("four at a time, every one tried, the failed ones told", async () => {
    let now = 0;
    let most = 0;
    const tried: number[] = [];
    const failed = await inPool([1, 2, 3, 4, 5, 6, 7, 8, 9], 4, async (n) => {
      tried.push(n);
      most = Math.max(most, ++now);
      await new Promise((r) => setTimeout(r, 1));
      now -= 1;
      if (n % 4 === 0) throw Error(`no ${n}`);
    });
    expect(most).toBe(4);
    expect(tried).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(failed.map((f) => f.item).sort()).toEqual([4, 8]);
  });
  test("the ones that failed are as they were, in their places, and the rest as they are now", () => {
    const [a, b, c] = [task("a"), task("b"), task("c")];
    const changed = { ...a, labels: ["new"] };
    const late = task("d");
    // b was refused its deletion, c was deleted, d came meanwhile.
    expect(putBack([late, changed], [a, b, c], new Set(["b"]))).toEqual([late, changed, b]);
  });
});
