import { expect, test } from "bun:test";
import type { Issue, IssueColumn, IssueSort, ProjectSprints } from "../src/api/types";
import { freeSorts, pressSort, sortIssues, sortReads, sortRules, withFirstSort } from "../src/lib/issue-sorts";
import { ISSUES_VIEW_DEFAULT, wholeIssuesView, withIssuesView } from "../src/lib/issues-view";

const up = (by: IssueSort["by"]): IssueSort => ({ by, desc: false });
const down = (by: IssueSort["by"]): IssueSort => ({ by, desc: true });

const columns = [
  { id: "doing", stage: "in_progress", position: 0 },
  { id: "later", stage: "todo", position: 1 },
  { id: "soon", stage: "todo", position: 0 },
] as IssueColumn[];
const AREA = "3f0c2a9e-1b7d-4c55-9e0a-2d4b6f8a1c3e";
const projects = [
  {
    projectId: "p1",
    sprints: [],
    fields: [
      {
        id: "scale",
        kind: "priority",
        name: "Priority",
        options: [
          { id: "s1", name: "Low", color: "gray", level: "low" },
          { id: "s2", name: "High", color: "gray", level: "high" },
          { id: "s3", name: "Maximum", color: "gray", level: "high" },
        ],
      },
      {
        id: AREA,
        kind: "select",
        name: "Area",
        options: [
          { id: "web", name: "Web", color: "gray" },
          { id: "app", name: "App", color: "gray" },
        ],
      },
    ],
  },
] as unknown as ProjectSprints[];
const names: Record<string, string> = { u1: "Zoe", u2: "Ángela", u3: "bruno" };
const reads = sortReads({ columns, projects, name: (a) => names[a.id] ?? "", locale: "es" });
const task = (number: number, over: Record<string, unknown> = {}) =>
  ({
    number,
    title: `Task ${number}`,
    status: "todo",
    columnId: "soon",
    priority: "normal",
    dueDate: null,
    updatedAt: "2026-03-01T00:00:00Z",
    assignees: [],
    labels: [],
    project: null,
    sprint: null,
    ...over,
  }) as unknown as Issue;
const order = (list: Issue[], ...sorts: IssueSort[]) => sortIssues(list, sorts, reads).map((i) => i.number);
const who = (id: string) => ({ assignees: [{ type: "person", id }] });

test("the first rule decides, the next breaks its ties, and what still ties stays as it came", () => {
  const list = [
    task(1, { priority: "low", dueDate: "2026-03-02" }),
    task(2, { priority: "high", dueDate: "2026-03-09" }),
    task(3, { priority: "high", dueDate: "2026-03-04" }),
    task(4, { priority: "low", dueDate: "2026-03-02" }),
  ];
  expect(order(list, down("priority"), up("due"))).toEqual([3, 2, 1, 4]);
  expect(order(list, up("priority"), down("due"))).toEqual([1, 4, 2, 3]);
  expect(order(list, up("due"), down("priority"), down("number"))).toEqual([4, 1, 3, 2]);
  // No rule: the very list, for the board's own order.
  expect(sortIssues(list, [], reads)).toBe(list);
});

test("a task with nothing in the field is last in either direction", () => {
  const cases: [IssueSort["by"], Record<string, unknown>, Record<string, unknown>][] = [
    ["due", { dueDate: "2026-03-02" }, { dueDate: "2026-03-04" }],
    ["assignee", who("u2"), who("u1")],
    ["project", { project: { id: "p8", name: "Atlas" } }, { project: { id: "p9", name: "Zebra" } }],
    ["sprint", { sprint: { startDate: "2026-03-02" } }, { sprint: { startDate: "2026-03-09" } }],
    ["label", { labels: ["bug", "zoo"] }, { labels: ["ops"] }],
    [
      `field:${AREA}`,
      { fields: [{ id: AREA, value: { id: "web" } }] },
      { fields: [{ id: AREA, value: { id: "app" } }] },
    ],
  ];
  for (const [by, first, second] of cases) {
    const list = [task(1), task(2, second), task(3, first)];
    expect([by, order(list, up(by))]).toEqual([by, [3, 2, 1]]);
    expect([by, order(list, down(by))]).toEqual([by, [2, 3, 1]]);
  }
  // Two with nothing go on to the next rule.
  expect(order([task(1), task(2)], up("due"), down("number"))).toEqual([2, 1]);
  // A field of a project that isn't here says nothing of any task.
  expect(order([task(2), task(1)], up("field:00000000-0000-7000-8000-000000000001"))).toEqual([2, 1]);
});

test("stages go by the board, names by the reader's language, numbers in a title as numbers", () => {
  const list = [
    task(1, { status: "in_progress", columnId: "doing", title: "Step 10" }),
    task(2, { columnId: "later", title: "Step 9", ...who("u1") }),
    task(3, { columnId: null, title: "apply", ...who("u3") }),
  ];
  expect(order(list, up("stage"))).toEqual([3, 2, 1]);
  expect(order(list, up("title"))).toEqual([3, 2, 1]);
  expect(order([...list, task(4, who("u2"))], up("assignee"))).toEqual([4, 3, 2, 1]);
});

test('the word "stage": the board\'s columns in order, the most urgent first in each', () => {
  const list = [
    task(1, { columnId: "later", priority: "low" }),
    task(2, { columnId: "later", priority: "high" }),
    task(3),
    task(4, { priority: "high" }),
  ];
  expect(order(list, ...sortRules({ sort: "stage" }))).toEqual([4, 3, 2, 1]);
});

test("a project's own scale: the most urgent option first, a task with none chosen last", () => {
  const own = (n: number, id?: string) =>
    task(n, {
      project: { id: "p1", name: "Site" },
      fields: id ? [{ id: "scale", kind: "priority", value: { id } }] : [],
    });
  const list = [own(1), own(2, "s1"), own(3, "s3"), own(4, "s2")];
  expect(order(list, down("priority"))).toEqual([3, 4, 2, 1]);
  expect(order(list, up("priority"))).toEqual([2, 4, 3, 1]);
});

test("the order's old word: read as its rules, and it decides when an app of before them changed it", () => {
  expect(sortRules({ sort: "stage" })).toEqual([up("stage"), down("priority")]);
  expect(sortRules({ sort: "updated" })).toEqual([down("updated")]);
  expect(sortRules({})).toEqual([]);
  const mine = [down("due"), up("title")];
  expect(sortRules({ sort: "due", sorts: mine })).toEqual(mine);
  // It sent back the rules it was given beside its own choice.
  expect(sortRules({ sort: "priority", sorts: mine })).toEqual([down("priority")]);
  expect(sortRules({ sort: "manual", sorts: mine })).toEqual([]);
  // A view kept before there were rules is whole, and a change writes both.
  const { sorts: _, ...before } = { ...ISSUES_VIEW_DEFAULT, sort: "due" as const };
  expect(wholeIssuesView(before).sorts).toEqual([up("due")]);
  expect(withIssuesView(before, { sorts: [up("title"), up("due")] })).toMatchObject({
    sort: "manual",
    sorts: [up("title"), up("due")],
  });
  expect(withIssuesView({ sorts: mine }, { sort: "updated" })).toMatchObject({
    sort: "updated",
    sorts: [down("updated")],
  });
});

test("a press on a name: alone, the other way round, none; with Shift it joins, turns and leaves the others", () => {
  const press = (sorts: IssueSort[], by: IssueSort["by"], add = false) => pressSort(sorts, by, add);
  expect(press([], "priority")).toEqual([down("priority")]);
  expect(press([down("priority")], "priority")).toEqual([up("priority")]);
  expect(press([up("priority")], "priority")).toEqual([]);
  expect(press([up("title"), up("due")], "due")).toEqual([up("due")]);
  const two = press([down("priority")], "due", true);
  expect(two).toEqual([down("priority"), up("due")]);
  expect(press(two, "priority", true)).toEqual([up("priority"), up("due")]);
  expect(press([down("priority"), down("due")], "due", true)).toEqual([down("priority")]);
});

test("the phone changes the first rule and keeps the rest; each field is offered once", () => {
  const two = [down("priority"), up("due")];
  expect(withFirstSort(two, "title")).toEqual([up("title"), up("due")]);
  expect(withFirstSort(two, "due")).toEqual([up("due")]);
  expect(withFirstSort(two, "manual")).toEqual([]);
  const free = freeSorts(two, false, projects[0]?.fields?.filter((f) => f.kind === "select") ?? []);
  expect(free).toEqual(["stage", "updated", "assignee", "project", "title", "number", "label", `field:${AREA}`]);
});
