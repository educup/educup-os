import { hashKey } from "@tanstack/react-query";
import type { IssuesView, NamedIssuesView } from "../api/types";
import { NO_PROJECT } from "./issue-projects";

/** Tasks' named views (ADR 0333), as the web and the phone both read them. */

/** The view everyone starts with, theirs alone and unnamed, as an address says it (`?view=mine`). */
export const MY_VIEW = "mine";
/** Mirrors `ISSUE_VIEW_NAME_MAX`, packages/engine/src/issue-views.ts. */
export const ISSUE_VIEW_NAME_MAX = 60;
/** Mirrors `PERSONAL` there: always each person's, never a change to a view. */
const PERSONAL: readonly string[] = ["collapsed", "widths"] satisfies (keyof IssuesView)[];

/** The parts of a view everyone shares, in a form two of them can be compared by, whatever their order. */
const shared = (view: IssuesView) =>
  hashKey([Object.fromEntries(Object.entries(view).filter(([part]) => !PERSONAL.includes(part)))]);

/** Whether I changed something of it that I haven't saved. */
export const isViewChanged = ({ view, mine }: Pick<NamedIssuesView, "view" | "mine">) => shared(view) !== shared(mine);

/** `mine` with everything I changed taken back; my folded groups and widths stay. */
export const discarded = ({ view, mine }: Pick<NamedIssuesView, "view" | "mine">): IssuesView => ({
  ...view,
  collapsed: mine.collapsed,
  widths: mine.widths,
});

/** Whether the board picked in the projects' filter has tabs: the tasks with no project aren't a place of their own. */
export const hasViews = (project: string | undefined) => project !== NO_PROJECT;

/** The tabs of a place: every task's, or the board's of `project`. */
export const viewsOf = (views: readonly NamedIssuesView[], project: string | undefined) =>
  hasViews(project) ? views.filter((v) => v.projectId === (project || null)) : [];

/**
 * Which of a place's views is open, by its id, or `MY_VIEW`. `wanted` is what the address or the person says; with
 * nothing said, the last one opened there. One that is gone, or that this person never saw, is my own view.
 */
export function openViewId(tabs: readonly NamedIssuesView[], wanted: string | undefined): string {
  const found = wanted === undefined ? tabs.find((v) => v.open) : tabs.find((v) => v.id === wanted);
  return found?.id ?? MY_VIEW;
}
