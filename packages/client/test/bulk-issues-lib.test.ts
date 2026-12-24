import { describe, expect, test } from "bun:test";
import type { Actor, Issue, IssuePatch, ProjectField, ProjectSprints } from "../src/api/types";
import {
  assigneeCounts,
  BULK_LIMIT,
  bulkIssues,
  bulkOutcome,
  bulkPatch,
  bulkPriorities,
  bulkSprints,
  commonOf,
  labelCounts,
  runBulk,
  TASK_LABELS_MAX,
} from "../src/lib/bulk-issues";

const ada: Actor = { type: "agent", id: "ada" };
const bento: Actor = { type: "agent", id: "bento" };
const me: Actor = { type: "person", id: "me" };

const scale: ProjectField = {
  id: "scale",
  kind: "priority",
  name: "Urgency",
  options: [
    { id: "low", name: "Low", color: "graphite", level: "low" },
    { id: "max", name: "Maximum", color: "rose", level: "high" },
  ],
};
const sprint = (id: string) => ({ id, name: id, startDate: "2026-10-12", days: 7 });
/** Orbit has sprints and a scale of its own; Harbor only sprints; Plain has neither. */
const plans = [
  { projectId: "orbit", sprints: [sprint("o1"), sprint("o2")], fields: [scale] },
  { projectId: "harbor", sprints: [sprint("h1")] },
  { projectId: "plain", sprints: [] },
] as unknown as ProjectSprints[];
const project = (id: string) => ({ id, name: id, color: "indigo", archived: false });

const issue = (number: number, over: Partial<Issue> = {}) =>
  ({
    id: `i${number}`,
    number,
    status: "todo",
    columnId: "c1",
    priority: "normal",
    assignees: [],
    labels: [],
    dueDate: null,
    project: null,
    sprint: null,
    fields: [],
    ...over,
  }) as unknown as Issue;

describe("what one change saves on each task", () => {
  test("someone added or taken off keeps everyone else on it", () => {
    const i = issue(1, { assignees: [me, ada] });
    expect(bulkPatch(i, { type: "assignee", who: bento, add: true }, plans)).toEqual({ assignees: [me, ada, bento] });
    expect(bulkPatch(i, { type: "assignee", who: me, add: false }, plans)).toEqual({ assignees: [ada] });
    expect(bulkPatch(i, { type: "assignee", who: ada, add: true }, plans)).toBe("same");
    expect(bulkPatch(i, { type: "assignee", who: bento, add: false }, plans)).toBe("same");
    // A person and an agent with one id are two.
    expect(bulkPatch(i, { type: "assignee", who: { type: "person", id: "ada" }, add: false }, plans)).toBe("same");
  });

  test("someone who can't see a task isn't added to it, and can always be taken off", () => {
    const may = (i: Issue) => i.number === 1;
    const add = (i: Issue) => bulkPatch(i, { type: "assignee", who: me, add: true, may }, plans);
    expect([add(issue(1)), add(issue(2)), add(issue(3, { assignees: [me] }))]).toEqual([
      { assignees: [me] },
      null,
      "same",
    ]);
    const off = bulkPatch(issue(2, { assignees: [me, ada] }), { type: "assignee", who: me, add: false, may }, plans);
    expect(off).toEqual({ assignees: [ada] });
  });

  test("a label added or taken off keeps the others; a task with no room for one more can't take it", () => {
    const i = issue(1, { labels: ["bug", "Web"] });
    expect(bulkPatch(i, { type: "label", label: "api", add: true }, plans)).toEqual({ labels: ["bug", "Web", "api"] });
    expect(bulkPatch(i, { type: "label", label: "web", add: true }, plans)).toBe("same");
    expect(bulkPatch(i, { type: "label", label: "web", add: false }, plans)).toEqual({ labels: ["bug"] });
    const full = issue(2, { labels: Array.from({ length: TASK_LABELS_MAX }, (_, n) => `l${n}`) });
    expect(bulkPatch(full, { type: "label", label: "one more", add: true }, plans)).toBeNull();
  });

  test("a sprint goes only to its project's tasks; none, to the ones that could have one", () => {
    const orbit = issue(1, { project: project("orbit"), sprint: sprint("o1") } as Partial<Issue>);
    const harbor = issue(2, { project: project("harbor") } as Partial<Issue>);
    const plain = issue(3, { project: project("plain") } as Partial<Issue>);
    const to = (i: Issue, sprintId: string | null) => bulkPatch(i, { type: "sprint", sprintId }, plans);
    expect([to(orbit, "o2"), to(orbit, "o1"), to(harbor, "o2"), to(plain, "o2"), to(issue(4), "o2")]).toEqual([
      { sprintId: "o2" },
      "same",
      null,
      null,
      null,
    ]);
    expect([to(orbit, null), to(harbor, null), to(plain, null)]).toEqual([{ sprintId: null }, "same", null]);
  });

  test("a project's own scale goes only to its tasks, and the workspace's levels to every one", () => {
    const max = { id: "scale", kind: "priority", name: "Urgency", value: scale.options[1] };
    const orbit = issue(1, { project: project("orbit"), fields: [max], priority: "high" } as unknown as Partial<Issue>);
    const field = (i: Issue, option: string | null) => bulkPatch(i, { type: "field", field: scale, option }, plans);
    expect(field(orbit, "low")).toEqual({ fields: { scale: "low" } });
    expect(field(orbit, "max")).toBe("same");
    expect(field(orbit, null)).toEqual({ fields: { scale: null } });
    expect(field(issue(2), "low")).toBeNull();
    expect(bulkPatch(orbit, { type: "priority", priority: "high" }, plans)).toBe("same");
    expect(bulkPatch(orbit, { type: "priority", priority: "low" }, plans)).toEqual({ priority: "low" });
    // Nothing chosen on its scale yet reads as normal, but isn't one of its options.
    const unset = issue(3, { project: project("orbit") } as Partial<Issue>);
    expect(bulkPatch(unset, { type: "priority", priority: "normal" }, plans)).toEqual({ priority: "normal" });
  });

  test("a column, a stage, a date and a project", () => {
    const i = issue(1, { dueDate: "2026-10-20" });
    expect(bulkPatch(i, { type: "column", column: { id: "c2", stage: "done" } }, plans)).toEqual({ columnId: "c2" });
    expect(bulkPatch(i, { type: "column", column: { id: "c1", stage: "todo" } }, plans)).toBe("same");
    expect(bulkPatch(i, { type: "status", status: "done" }, plans)).toEqual({ status: "done" });
    expect(bulkPatch(i, { type: "due", dueDate: null }, plans)).toEqual({ dueDate: null });
    expect(bulkPatch(i, { type: "due", dueDate: "2026-10-20" }, plans)).toBe("same");
    expect(bulkPatch(i, { type: "project", projectId: "orbit" }, plans)).toEqual({ projectId: "orbit" });
    expect(bulkPatch(i, { type: "project", projectId: null }, plans)).toBe("same");
  });
});

describe("running it on several", () => {
  test("a few at a time, every one of them, in no more requests than there are tasks", async () => {
    let going = 0;
    let most = 0;
    const seen: number[] = [];
    const r = await runBulk(
      Array.from({ length: 11 }, (_, n) => n),
      async (n) => {
        going += 1;
        most = Math.max(most, going);
        await Promise.resolve();
        await Promise.resolve();
        seen.push(n);
        going -= 1;
      },
    );
    expect(most).toBe(BULK_LIMIT);
    expect(seen.sort((a, b) => a - b)).toEqual(r.sent);
    expect(r.sent).toHaveLength(11);
    expect(await runBulk([], async () => {})).toEqual({ sent: [], failed: [] });
  });

  test("one that fails never stops the others, and is told apart from the ones it doesn't apply to", async () => {
    const tasks = [
      issue(1, { project: project("orbit") } as Partial<Issue>),
      issue(2, { project: project("orbit") } as Partial<Issue>),
      issue(3, { project: project("orbit"), sprint: sprint("o2") } as Partial<Issue>),
      issue(4),
    ];
    const saved: [string, IssuePatch][] = [];
    const save = (refused: string[]) => async (i: Issue, patch: IssuePatch) => {
      if (refused.includes(i.id)) throw new Error("no");
      saved.push([i.id, patch]);
    };
    const r = await bulkIssues(tasks, { type: "sprint", sprintId: "o2" }, plans, save(["i1"]));
    expect(saved).toEqual([["i2", { sprintId: "o2" }]]);
    const ids = (list: Issue[]) => list.map((i) => i.id);
    expect([ids(r.sent), ids(r.same), ids(r.skipped), r.failed.map((f) => f.item.id)]).toEqual([
      ["i2"],
      ["i3"],
      ["i4"],
      ["i1"],
    ]);
    expect(bulkOutcome(r)).toEqual({ kind: "failed", count: 1, total: 4 });
    // All went well: in 3 of the 4, as the fourth has no sprints.
    const ok = await bulkIssues(tasks, { type: "sprint", sprintId: "o2" }, plans, save([]));
    expect(bulkOutcome(ok)).toEqual({ kind: "partly", count: 3, total: 4 });
  });

  test("what it says when all changed, and when none had to", () => {
    const r = { sent: [1, 2], same: [3], skipped: [], failed: [] };
    expect(bulkOutcome(r)).toEqual({ kind: "changed", count: 2, total: 3 });
    expect(bulkOutcome({ ...r, sent: [] })).toEqual({ kind: "nothing", count: 0, total: 1 });
  });
});

describe("what to offer for several", () => {
  test("who and which labels can be taken off, with how many have each", () => {
    const tasks = [
      issue(1, { assignees: [me, ada], labels: ["bug", "Bug"] }),
      issue(2, { assignees: [ada], labels: ["bug", "api"] }),
    ];
    expect(assigneeCounts(tasks)).toEqual([
      { who: ada, count: 2 },
      { who: me, count: 1 },
    ]);
    expect(labelCounts(tasks)).toEqual([
      { label: "bug", count: 2 },
      { label: "api", count: 1 },
    ]);
  });

  test("a value is checked only when they all have it", () => {
    expect(commonOf([1, 1], () => "a")).toBe("a");
    expect(commonOf(["a", "b"], (v) => v)).toBeUndefined();
    expect(commonOf([1, 2], () => null)).toBeNull();
    expect(commonOf([], () => "a")).toBeUndefined();
  });

  test("the sprints and the scales of the projects they are in", () => {
    const orbit = issue(1, { project: project("orbit") } as Partial<Issue>);
    const harbor = issue(2, { project: project("harbor") } as Partial<Issue>);
    expect(bulkSprints([orbit, harbor, issue(3)], plans).map((s) => [s.project.id, s.sprints.length])).toEqual([
      ["orbit", 2],
      ["harbor", 1],
    ]);
    expect(bulkSprints([issue(3)], plans)).toEqual([]);
    // All on one scale: that scale alone. Any of them off it: the three levels every task takes, too.
    expect(bulkPriorities([orbit], plans)).toMatchObject({ levels: false, scales: [{ scale: { id: "scale" } }] });
    expect(bulkPriorities([orbit, harbor], plans).levels).toBe(true);
    expect(bulkPriorities([harbor], plans)).toEqual({ levels: true, scales: [] });
  });
});
