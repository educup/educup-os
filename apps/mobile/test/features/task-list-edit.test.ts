import { describe, expect, test } from "bun:test";
import type { Issue, ProjectSprints } from "@agenteschat/client";
import { canDeleteIssue } from "@agenteschat/client/lib/issues";
import { pickedTasks, quickFields, searchTasks, tasksShown, togglePicked } from "../../src/features/issues/logic";
import { mayCreate } from "../../src/features/new/logic";
import { translator } from "./fixtures";

const NOW = new Date(2026, 9, 17, 15, 0);
const old = new Date(2026, 9, 1).toISOString();

const issue = (number: number, over: Partial<Issue> = {}) =>
  ({
    id: `i${number}`,
    number,
    title: `Task ${number}`,
    status: "todo",
    priority: "normal",
    assignees: [],
    labels: [],
    work: null,
    project: null,
    sprint: null,
    boardRank: 0,
    updatedAt: old,
    createdBy: { type: "person", id: "me" },
    ...over,
  }) as unknown as Issue;

const plans = [
  {
    projectId: "orbit",
    sprints: [{ id: "s1", name: "Sprint 1", startDate: "2020-01-06", days: 7 }],
    fields: [
      { id: "scale", kind: "priority", name: "Urgency", options: [] },
      { id: "area", kind: "select", name: "Area", options: [] },
      { id: "labels", kind: "labels", name: "Labels", options: [] },
    ],
  },
] as unknown as ProjectSprints[];

describe("a held task's quick changes", () => {
  test("every task has the same six, a sprint only where its project has them, then its project's own fields", () => {
    const keys = (i: Issue) => quickFields(i, plans).map((f) => f.key);
    expect(keys(issue(1))).toEqual(["status", "assignee", "priority", "due", "labels", "project"]);
    const orbit = issue(2, { project: { id: "orbit", name: "Orbit", color: "indigo" } } as Partial<Issue>);
    // Its scale is its priority and its labels are its labels: neither is listed twice.
    expect(keys(orbit)).toEqual(["status", "assignee", "priority", "sprint", "due", "labels", "project", "field:area"]);
    expect(quickFields(orbit, plans).at(-1)?.name).toBe("Area");
  });

  test("only who may post changes tasks, and deletes only their own unless they administer", () => {
    const member = { permissions: ["post"] };
    expect([mayCreate(member, "task"), mayCreate({ permissions: [] }, "task"), mayCreate(null, "task")]).toEqual([
      true,
      false,
      false,
    ]);
    const others = issue(1, { createdBy: { type: "person", id: "someone" } } as Partial<Issue>);
    expect(canDeleteIssue(member as never, issue(2), "me")).toBe(true);
    expect(canDeleteIssue(member as never, others, "me")).toBe(false);
    expect(canDeleteIssue({ permissions: ["post", "administrator"] } as never, others, "me")).toBe(true);
  });
});

describe("picking several tasks", () => {
  const list = [
    issue(1),
    issue(2, { title: "Fix the `login`" }),
    issue(3, { status: "done" }),
    issue(4, { status: "in_progress", assignees: [{ type: "person", id: "me" }] } as Partial<Issue>),
  ];

  test("a tap picks one and another leaves it, the set before it kept as it was", () => {
    const one = togglePicked(new Set(), "i1");
    const two = togglePicked(one, "i2");
    expect([[...one], [...two], [...togglePicked(two, "i1")]]).toEqual([["i1"], ["i1", "i2"], ["i2"]]);
  });

  test("a task that is gone, or left the filters, is never among the ones changed", () => {
    expect(pickedTasks(list, new Set(["i2", "gone", "i4"])).map((i) => i.id)).toEqual(["i2", "i4"]);
  });

  test("select all takes what the screen shows: the search and the list's sections, or the whole board", () => {
    const shown = (how: Partial<Parameters<typeof tasksShown>[1]>) =>
      tasksShown(list, { view: "list", query: "", bySprint: false, meId: "me", ...how }, NOW).map((i) => i.number);
    // Mine first; a task done days ago isn't in the list.
    expect(shown({})).toEqual([4, 2, 1]);
    expect(shown({ query: "login" })).toEqual([2]);
    expect(shown({ bySprint: true })).toContain(3);
    expect(shown({ view: "board" })).toEqual([1, 2, 3, 4]);
  });

  test("the search reads the title without its marks, and the number", () => {
    expect(searchTasks(list, " the LOGIN ").map((i) => i.number)).toEqual([2]);
    expect(searchTasks(list, "#3").map((i) => i.number)).toEqual([3]);
    expect(searchTasks(list, "")).toBe(list);
  });

  test("the words count one and several", async () => {
    const pt = await translator("pt-BR");
    expect(pt("mobile.issues.bulk.changed", { count: 1 })).toBe("1 tarefa atualizada");
    expect(pt("mobile.issues.bulk.partly", { count: 3, total: 5 })).toBe(
      "Feito em 3 de 5 tarefas. Não se aplica às outras.",
    );
    expect(pt("mobile.issues.bulk.deleteTitle", { count: 4 })).toBe("Excluir 4 tarefas?");
    expect(pt("mobile.issues.bulk.failed", { count: 2 })).toBe("2 tarefas não mudaram e continuam selecionadas");
  });
});
