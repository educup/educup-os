import { expect, test } from "bun:test";
import type { ProjectSprints } from "../src/api/types";
import { taskColors } from "../src/lib/task-colors";

const project = (projectId: string, more: Partial<ProjectSprints>): ProjectSprints => ({
  projectId,
  github: null,
  unplannedColumns: [],
  sprints: [],
  ...more,
});

test("a column takes its GitHub project's color, and its stage's where there is none", () => {
  const colors = taskColors([
    project("p1", { columnColors: [{ columnId: "blocked", color: "rose" }] }),
    project("p2", { columnColors: [{ columnId: "blocked", color: "violet" }] }),
    project("p3", {}),
  ]);
  const blocked = { id: "blocked", stage: "in_progress" } as const;
  expect(colors.column(blocked, "p2")).toBe("violet");
  expect(colors.column(blocked, "p3")).toBe("amber");
  // A heading over tasks of any project.
  expect(colors.column(blocked)).toBe("rose");
  expect(colors.column({ id: "done", stage: "done" })).toBe("violet");
});

test("a label's color is its project's, whatever the case it is written in", () => {
  const options = [{ id: "bug", name: "Bug", color: "#d73a4a" }];
  const colors = taskColors([project("p1", { fields: [{ id: "l", kind: "labels", name: "Labels", options }] })]);
  expect(colors.label("Bug", "p1")).toBe("#d73a4a");
  expect(colors.label("bug", "p2")).toBeNull();
  expect(colors.label("bug", null)).toBeNull();
});
