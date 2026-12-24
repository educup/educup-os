import { hashKey } from "@tanstack/react-query";
import type { IssuesView, NamedIssuesView } from "../api/types";
import { ALL_PROJECTS } from "./issue-projects";

/** Tasks' views (ADR 0333), as the web and the phone both read them. */

/** The view everyone has, theirs alone, by its id: in an address too (`?view=mine`). */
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

/**
 * Which view is open, by its id. `wanted` is what the address or the person says; one that is gone, or that this person
 * never saw, is their own. With nothing said, the last one opened. A link to a project's board alone (`project`) opens
 * the view of that project opened last, or their own.
 */
export function openViewId(tabs: readonly NamedIssuesView[], wanted: string | undefined, project?: string): string {
  const board = project && project !== ALL_PROJECTS ? project : undefined;
  const found =
    wanted !== undefined
      ? tabs.find((v) => v.id === wanted)
      : board
        ? tabs.find((v) => v.open && v.view.project === board)
        : tabs.find((v) => v.last);
  return found?.id ?? MY_VIEW;
}

/** The project on screen, as a view says it: the address's (`asked`), or with none there the open view's own. */
export const projectShown = (asked: string | undefined, kept: string) =>
  asked === undefined ? kept : asked === ALL_PROJECTS ? "" : asked;

/** What the tasks' page opens with: which view, and the tasks it reads. */
export function tasksOpenOn(tabs: readonly NamedIssuesView[], search: { view?: string; project?: string }) {
  const id = openViewId(tabs, search.view, search.project);
  const mine = tabs.find((v) => v.id === id)?.mine;
  return {
    id,
    project: projectShown(search.project, mine?.project ?? ""),
    github: mine?.github ?? "",
    assignedToMe: mine?.assignedToMe ?? false,
  };
}
