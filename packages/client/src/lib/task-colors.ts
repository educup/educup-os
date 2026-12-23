import type { IssueColumn, IssuePriority, IssueStatus, ProjectSprints } from "../api/types";

/** A stage's color where its project brings none: GitHub's own for each. */
export const STAGE_COLOR: Record<IssueStatus, string> = {
  todo: "sky",
  in_progress: "amber",
  in_review: "green",
  done: "violet",
  canceled: "graphite",
};

/** The workspace's three priorities', for a project with no scale of its own. */
export const PRIORITY_COLOR: Record<IssuePriority, string> = { high: "rose", normal: "amber", low: "graphite" };

export interface TaskColors {
  /**
   * A board column's: its status's on its GitHub project, else its stage's. The columns are the workspace's, so with no
   * project named (a group's heading) it is the first project's that has it.
   */
  column: (column: Pick<IssueColumn, "id" | "stage">, projectId?: string | null) => string;
  /** A label's on its project's repositories; null for one only written here. */
  label: (name: string, projectId: string | null | undefined) => string | null;
}

/** The colors of the tasks' stages and labels, from the projects' fields as GitHub has them. */
export function taskColors(projects: readonly ProjectSprints[]): TaskColors {
  const columns = new Map<string, string>();
  const labels = new Map<string, string>();
  for (const p of projects) {
    for (const c of p.columnColors ?? []) {
      columns.set(`${p.projectId}:${c.columnId}`, c.color);
      if (!columns.has(c.columnId)) columns.set(c.columnId, c.color);
    }
    for (const o of p.fields?.find((f) => f.kind === "labels")?.options ?? [])
      labels.set(`${p.projectId}:${o.id}`, o.color);
  }
  return {
    column: ({ id, stage }, projectId) =>
      (projectId ? columns.get(`${projectId}:${id}`) : columns.get(id)) ?? STAGE_COLOR[stage],
    label: (name, projectId) => labels.get(`${projectId}:${name.toLowerCase()}`) ?? null,
  };
}
