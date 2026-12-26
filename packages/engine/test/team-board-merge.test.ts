import { describe, expect, test } from "bun:test";
import type { TeamBoardSettings } from "../src/team-board";
import { planPriorities, planStatuses } from "../src/team-board-connect";
import {
  assigneesToWrite,
  type BoardIssue,
  type BoardValues,
  criteriaOf,
  issueBody,
  joined,
  labelsToWrite,
  mergeList,
  mergeValues,
  readBody,
  valuesOfIssue,
  valuesOfTask,
} from "../src/team-board-merge";

const settings: TeamBoardSettings = {
  number: 7,
  actorId: "walter",
  audience: { roleIds: [], userIds: ["walter"] },
  repositories: [{ id: "R", name: "acme/shop", private: true }],
  defaultRepository: "R",
  status: { id: "S", options: { "o-todo": "todo", "o-done": "done" }, empty: "todo", notPlanned: "canceled" },
  priority: { id: "P", options: { low: "p1", normal: "p2", high: "p3" }, aliases: { p4: "high" } },
  people: { joao: { id: "U1", login: "joao-dev" } },
};
const people = new Map([["U1", "joao"]]);
const issue = (over: Partial<BoardIssue> = {}): BoardIssue => ({
  itemId: "I",
  archived: false,
  id: "N",
  number: 4,
  url: "https://github.com/acme/shop/issues/4",
  title: "Checkout fails",
  body: "Steps",
  closed: false,
  notPlanned: false,
  repository: { id: "R", name: "acme/shop" },
  author: null,
  labels: [],
  assignees: [],
  options: {},
  iterations: {},
  dates: {},
  parent: null,
  closedAt: null,
  comments: "0:",
  ...over,
});
const values = (over: Partial<BoardValues> = {}): BoardValues => ({
  title: "A",
  description: "",
  column: "todo",
  ...over,
});
const any = () => true;

describe("merging", () => {
  test("a change on one side goes to the other; the same change on both is agreed", () => {
    const base = values();
    expect(mergeValues(base, values({ title: "B" }), values(), any)).toMatchObject({
      inbound: {},
      outbound: { title: "B" },
    });
    expect(mergeValues(base, values(), values({ title: "B" }), any)).toMatchObject({
      inbound: { title: "B" },
      outbound: {},
    });
    const both = mergeValues(base, values({ title: "B" }), values({ title: "B" }), any);
    expect(both).toMatchObject({ inbound: {}, outbound: {}, agreed: { title: "B" } });
  });

  test("changed on both, the workspace's value stays: GitHub keeps the other in its history", () => {
    const { inbound, outbound } = mergeValues(values(), values({ title: "ours" }), values({ title: "theirs" }), any);
    expect(inbound).toEqual({});
    expect(outbound).toEqual({ title: "ours" });
  });

  test("a description conflict holds the body and accepts either side or combined text, including an empty choice", () => {
    const base = values({ description: "Original" });
    const local = values({ description: "Local", criteria: "x" });
    const remote = values({ description: "Remote", title: "Other" });
    const blocked = mergeValues(base, local, remote, any);
    expect(blocked.outbound).toEqual({});
    expect(blocked.inbound).toEqual({ title: "Other" });
    expect(blocked.agreed.descriptionConflict).toEqual({ local: "Local", remote: "Remote" });
    for (const choice of ["Local", "Remote", "Both", ""]) {
      const ready = mergeValues(
        { ...base, descriptionConflict: { local: "Local", remote: "Remote", choice } },
        local,
        remote,
        any,
      );
      expect(ready.agreed.descriptionConflict).toBeUndefined();
      expect(ready.outbound.description ?? remote.description).toBe(choice);
      expect(ready.inbound.description ?? local.description).toBe(choice);
    }
  });

  test("a column with no status on GitHub waits here, and follows the card when it moves there", () => {
    const none = () => false;
    const waiting = mergeValues(values(), values({ column: "own" }), values(), none);
    expect([waiting.inbound, waiting.outbound]).toEqual([{}, {}]);
    expect(mergeValues(values(), values({ column: "own" }), values({ column: "done" }), none).inbound).toEqual({
      column: "done",
    });
  });

  test("what one side can't say is left alone on both", () => {
    const { column: _, ...unknown } = values({ title: "B" });
    expect(mergeValues(values(), values({ column: "done" }), unknown, any).outbound).toEqual({});
  });

  test("lists merge entry by entry: adding on both keeps both, taking off on either takes off", () => {
    expect(mergeList(["a", "b"], ["a", "b", "c"], ["b", "d"])).toEqual(["b", "c", "d"]);
    const { inbound, outbound } = mergeValues(
      { ...values(), labels: ["a"] },
      values({ labels: ["a", "mine"] }),
      values({ labels: ["a", "theirs"] }),
      any,
    );
    expect(inbound.labels).toEqual(["a", "mine", "theirs"]);
    expect(outbound.labels).toEqual(["a", "mine", "theirs"]);
  });
});

test("a sprint never compared before is GitHub's, unless only the task has one", () => {
  const met = { title: "A", description: "", column: "todo" };
  const merge = (local: string, remote: string, base = {}) =>
    mergeValues({ ...met, ...base }, values({ sprint: local }), values({ sprint: remote }), any);
  expect(merge("", "now")).toMatchObject({ inbound: { sprint: "now" }, outbound: {} });
  expect(merge("now", "")).toMatchObject({ inbound: {}, outbound: { sprint: "now" } });
  // Compared before: taken out here is taken out there.
  expect(merge("", "now", { sprint: "now" })).toMatchObject({ inbound: {}, outbound: { sprint: "" } });
});

test("a field, a date and a parent merge each on its own, and one never compared is GitHub's", () => {
  const merge = (base: object, local: object, remote: object) =>
    mergeValues({ title: "A", ...base }, values({ fields: local as never }), values({ fields: remote as never }), any);
  expect(merge({}, { P: "", due: "" }, { P: "p4", due: "" })).toMatchObject({
    inbound: { fields: { P: "p4" } },
    outbound: {},
    agreed: { fields: { due: "" } },
  });
  const met = { fields: { P: "p1", due: "2026-01-01", parent: "N1" } };
  const { inbound, outbound } = merge(
    met,
    { P: "p2", due: "2026-01-01", parent: "" },
    { P: "p3", due: "2026-02-02", parent: "N1" },
  );
  expect(inbound).toEqual({ fields: { due: "2026-02-02" } });
  expect(outbound).toEqual({ fields: { P: "p2", parent: "" } });
  expect(joined(met, outbound).fields).toEqual({ P: "p2", due: "2026-01-01", parent: "" });
});

describe("reading an issue", () => {
  test("status, the project's own fields, its date and its parent, and an empty card", () => {
    const followed = { options: new Map([["P", new Set(["p1", "p4"])]]), deadline: "D", issues: new Set(["N1"]) };
    const read = (over: Partial<BoardIssue>) => valuesOfIssue(issue(over), settings, people, {}, followed);
    expect(read({ options: { S: "o-done", P: "p4" }, dates: { D: "2026-12-24" }, parent: "N1" })).toMatchObject({
      column: "done",
      fields: { P: "p4", due: "2026-12-24", parent: "N1" },
    });
    expect(read({})).toMatchObject({ column: "todo", fields: { P: "", due: "", parent: "" } });
    // An option made since the fields were read, and a parent that is no task here, can't be compared.
    expect(read({ options: { P: "p9" }, parent: "elsewhere" }).fields).toEqual({ due: "" });
    // A status added on GitHub since has no column: the task stays where it is.
    expect(valuesOfIssue(issue({ options: { S: "o-new" } }), settings, people).column).toBeUndefined();
  });

  test("closed as not planned is canceled, whatever its status says", () => {
    const closed = issue({ closed: true, notPlanned: true, options: { S: "o-done" } });
    expect(valuesOfIssue(closed, settings, people).column).toBe("canceled");
  });

  test("a list GitHub cut short says nothing, and someone it refused as assignee isn't taken off the task", () => {
    const cut = valuesOfIssue(issue({ labels: null, assignees: null, options: null }), settings, people);
    expect([cut.labels, cut.people, cut.column, cut.fields]).toEqual([undefined, undefined, undefined, undefined]);
    const base = { unassignable: ["joao"] };
    const task = {
      title: "t",
      description: "",
      criteria: [],
      column: "todo",
      labels: [],
      people: ["joao"],
    };
    expect(valuesOfTask(task, settings, people, base).people).toEqual([]);
    expect(valuesOfIssue(issue(), settings, people, base).people).toEqual([]);
  });
});

test("labels and assignees written whole keep what the workspace can't hold", () => {
  const long = "x".repeat(41);
  expect(labelsToWrite(["bug", "new"], ["Bug", "gone", long])).toEqual(["Bug", long, "new"]);
  const remote = [
    { id: "U1", login: "joao-dev" },
    { id: "U9", login: "outsider" },
  ];
  expect(assigneesToWrite([], remote, settings, people)).toEqual(["outsider"]);
  expect(assigneesToWrite(["joao"], [], settings, people)).toEqual(["joao-dev"]);
});

describe("the body", () => {
  test("the criteria travel as a checklist and come back as they were, ticks included", () => {
    const criteria = JSON.stringify([
      ["Works on Safari", true],
      ["Has a test", false],
    ]);
    const body = issueBody("Two lines\n\nof text", criteria);
    expect(body).toContain("- [x] Works on Safari\n- [ ] Has a test");
    expect(readBody(body.replaceAll("\n", "\r\n"))).toEqual({ description: "Two lines\n\nof text", criteria });
    expect(readBody(issueBody("", criteria))).toEqual({ description: "", criteria });
    expect(issueBody("Only words", "[]")).toBe("Only words");
  });

  test("a checklist someone wrote in an issue stays in its description", () => {
    expect(readBody("- [ ] mine\n")).toEqual({ description: "- [ ] mine", criteria: "[]" });
  });

  test("a criterion that keeps its words keeps its id and who checked it", () => {
    const doneBy = { type: "person", id: "walter" };
    const now = [
      { id: "1", text: "Works  on Safari", done: true, doneBy },
      { id: "2", text: "Has a test", done: false },
    ];
    const next = criteriaOf(
      JSON.stringify([
        ["Has a test", true],
        ["Works on Safari", true],
        ["New one", false],
      ]),
      now,
    );
    expect(next[0]).toEqual({ id: "2", text: "Has a test", done: true });
    expect(next[1]).toEqual(now[0]!);
    expect(next[2]).toMatchObject({ text: "New one", done: false });
  });
});

describe("the plan for a board", () => {
  const columns = (["todo", "in_progress", "in_review", "done", "canceled"] as const).map((stage) => ({
    id: stage,
    stage,
    name: null as string | null,
  }));
  const named = (...names: string[]) => names.map((name) => ({ id: name, name }));

  test("each status takes its stage's column or a new one beside it, never one another has", () => {
    const plan = planStatuses(
      named("Backlog", "Blocked", "Todo", "In Progress", "In Testing", "To Merge", "Done"),
      columns,
    );
    expect(plan.map((p) => [p.name, p.columnId, p.stage])).toEqual([
      ["Backlog", null, "todo"],
      ["Blocked", null, "in_progress"],
      ["Todo", "todo", "todo"],
      ["In Progress", "in_progress", "in_progress"],
      ["In Testing", null, "in_review"],
      ["To Merge", null, "in_review"],
      ["Done", "done", "done"],
    ]);
  });

  test("a column of the same name is reused, and Spanish names read the same", () => {
    const plan = planStatuses(named("En progreso", "Backlog", "Hecho"), [
      ...columns,
      { id: "b", stage: "todo", name: "backlog" },
    ]);
    expect(plan.map((p) => p.columnId)).toEqual(["in_progress", "b", "done"]);
  });

  test("priorities by how they start, a misspelt one too", () => {
    expect(planPriorities(named("Low", "Medium", "Hight", "Maximum")).map((p) => p.priority)).toEqual([
      "low",
      "normal",
      "high",
      "high",
    ]);
  });
});
