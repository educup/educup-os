import { describe, expect, test } from "bun:test";
import type { IssueSprintRef } from "../src/api/types";
import {
  ISSUES_VIEW_DEFAULT,
  issueInView,
  issueSliceKeys,
  sliceCounts,
  sortIssues,
  withIssuesView,
} from "../src/lib/issues-view";
import { followingSprint, localDay, pickableSprints, sprintDates, sprintEnd, sprintMarks } from "../src/lib/sprints";

const sprint = (id: string, startDate: string, days = 7): IssueSprintRef => ({ id, name: id, startDate, days });
const A = sprint("A", "2026-12-07");
const B = sprint("B", "2026-12-14");
const C = sprint("C", "2026-12-21");
const D = sprint("D", "2026-12-28");
const E = sprint("E", "2027-01-04");
const own = (projectId: string, sprints: IssueSprintRef[]) => ({
  projectId,
  github: null,
  unplannedColumns: [],
  sprints,
});

describe("sprints", () => {
  test("each project has its own current sprint, and a break has none", () => {
    const marks = (day: string) => Object.fromEntries(sprintMarks([own("p", [D, A, C, B])], day));
    expect(marks("2026-12-27")).toEqual({ B: "previous", C: "current", D: "next" });
    expect(Object.fromEntries(sprintMarks([own("p", [A, C]), own("q", [B])], "2026-12-15"))).toEqual({
      A: "previous",
      C: "next",
      B: "current",
    });
  });

  test("the picker starts at the current one, leaves old ones out and keeps the one the task is in", () => {
    const names = (keep?: IssueSprintRef) => pickableSprints([A, B, C, D, E], keep, "2026-12-22").map((s) => s.id);
    expect(names()).toEqual(["C", "D", "E", "B"]);
    expect(names(A)).toEqual(["C", "D", "E", "B", "A"]);
  });

  test("the next sprint follows the last one, a day after it, its number one more", () => {
    expect(followingSprint([], "Sprint", "2026-12-22")).toEqual({ name: "Sprint 1", startDate: "2026-12-22", days: 7 });
    const named = (name: string) => followingSprint([{ ...D, name }, A], "Sprint").name;
    expect(followingSprint([D, A], "Sprint")).toMatchObject({ startDate: "2027-01-04", days: 7 });
    expect([named("Sprint 26.51"), named("Week 09"), named("Launch")]).toEqual(["Sprint 26.52", "Week 10", "Launch 2"]);
  });

  test("its days are the ones it has in any timezone, its year only when it isn't this one", () => {
    expect(sprintEnd(C)).toBe("2026-12-27");
    expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
    const text = sprintDates(C, "en", "2026-12-22");
    expect(text).toContain("Dec 21");
    expect(text).toContain("27");
    expect(text).not.toContain("2026");
    expect(sprintDates(D, "en", "2026-12-22")).toContain("2027");
  });
});

describe("the tasks by sprint and by slice", () => {
  const task = (over: object = {}) => ({
    status: "todo",
    priority: "normal" as const,
    labels: [] as string[],
    updatedAt: "2026-12-22T00:00:00.000Z",
    dueDate: null,
    columnId: "col-1",
    assignees: [] as { type: string; id: string }[],
    sprint: null as IssueSprintRef | null,
    ...over,
  });

  test("the sprint filter reads from today, by id, and the tasks in none", () => {
    const marks = sprintMarks([own("p", [A, B, C, D])], "2026-12-22");
    const seen = (sprints: string[]) =>
      [A, B, C, D, null]
        .filter((s) =>
          issueInView(task({ sprint: s }), ["none"], withIssuesView(ISSUES_VIEW_DEFAULT, { sprints }), 0, marks),
        )
        .map((s) => s?.id ?? "none");
    expect(seen([])).toEqual(["A", "B", "C", "D", "none"]);
    expect(seen(["previous", "current", "next"])).toEqual(["B", "C", "D"]);
    expect(seen(["none", "A"])).toEqual(["A", "none"]);
  });

  test("a task two people have counts for both, one nobody has for nobody", () => {
    const ana = { type: "person", id: "ana" };
    const list = [task({ assignees: [ana, { type: "agent", id: "x" }] }), task({ assignees: [ana] }), task()];
    expect(Object.fromEntries(sliceCounts(list, "assignee"))).toEqual({ "person:ana": 2, "agent:x": 1, none: 1 });
    // A label named "none" is not the tasks with no label.
    expect(issueSliceKeys(task({ labels: ["none"] }), "label")).toEqual(["label:none"]);
    expect(issueSliceKeys(task(), "label")).toEqual(["none"]);
    expect(issueSliceKeys(task({ sprint: C }), "sprint")).toEqual(["C"]);
  });

  test("by stage: the board's columns in order, the most urgent first in each", () => {
    const at = (name: string, column: number, priority: "high" | "normal" | "low") => ({
      ...task({ priority }),
      name,
      column,
    });
    const list = [at("c", 1, "low"), at("d", 1, "high"), at("a", 0, "normal"), at("b", 0, "high")];
    expect(sortIssues(list, "stage", (i) => i.column).map((i) => i.name)).toEqual(["b", "a", "d", "c"]);
  });
});
