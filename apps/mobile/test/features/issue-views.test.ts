import { describe, expect, test } from "bun:test";
import type { IssuesView, NamedIssuesView } from "@agenteschat/client";
import {
  discarded,
  isViewChanged,
  MY_VIEW,
  openViewId,
  projectShown,
  tasksOpenOn,
} from "@agenteschat/client/lib/issue-views";
import { ISSUES_VIEW_DEFAULT, withIssuesView } from "@agenteschat/client/lib/issues-view";
import { projectSync } from "@agenteschat/client/lib/project-sync";
import { isFiltered, lookOf, NO_FILTERS } from "../../src/features/issues/logic";

const own = {
  board: false,
  bySprint: false,
  sprint: "",
  assignees: [],
  assignedToMe: false,
  sorts: [],
  project: "",
  github: "",
};
const named = (id: string, over: Partial<NamedIssuesView> = {}): NamedIssuesView => ({
  id,
  projectId: null,
  name: id,
  private: false,
  view: ISSUES_VIEW_DEFAULT,
  mine: ISSUES_VIEW_DEFAULT,
  open: false,
  last: false,
  ...over,
});

describe("the named views of Tasks on the phone", () => {
  test("with none open the screen looks as the person left it, and that is what a new view keeps", () => {
    expect(lookOf(null, own)).toEqual({ ...ISSUES_VIEW_DEFAULT, layout: "list" });
    expect(lookOf(null, { ...own, board: true, bySprint: true, sprint: "current" })).toEqual({
      ...ISSUES_VIEW_DEFAULT,
      group: "sprint",
      sprints: ["current"],
    });
  });

  test("whose tasks they are is the view's own on every device, and mine alone can be cleared as any filter", () => {
    const look = lookOf(null, { ...own, assignees: ["agent:a1"], assignedToMe: true });
    expect(look).toMatchObject({ assignees: ["agent:a1"], assignedToMe: true });
    expect(isFiltered(lookOf(null, { ...own, assignedToMe: true }))).toBe(true);
    expect(isFiltered(withIssuesView(look, NO_FILTERS))).toBe(false);
  });

  test("the project and the GitHub filter are the view's own on every device, my own view's too", () => {
    const look = lookOf(null, { ...own, project: "p1", github: "has:pr" });
    expect(look).toMatchObject({ project: "p1", github: "has:pr", layout: "list" });
    expect(isFiltered(look)).toBe(true);
    // Clearing the filters leaves the project, which has its own chip.
    expect(withIssuesView(look, NO_FILTERS)).toMatchObject({ project: "p1", github: "" });
  });

  test("an open one decides everything, whatever was picked before", () => {
    const view = withIssuesView({}, { layout: "board", priorities: ["high"] });
    expect(lookOf(view, { ...own, assignees: ["none"], sprint: "next" })).toEqual(view);
  });

  test("the order is the open view's, or the one the person keeps with none open", () => {
    const sorts = [
      { by: "due" as const, desc: false },
      { by: "title" as const, desc: true },
    ];
    expect(lookOf(null, { ...own, sorts })).toMatchObject({ sort: "due", sorts });
    const view = withIssuesView({}, { sorts: [{ by: "priority", desc: true }] });
    expect(lookOf(view, { ...own, sorts }).sorts).toEqual([{ by: "priority", desc: true }]);
    // A rule more after the same first one is a change to the view, though its old word says the same.
    const more = withIssuesView(view, { sorts: [...view.sorts, ...sorts] });
    expect(more.sort).toBe(view.sort);
    expect(isViewChanged({ view, mine: more })).toBe(true);
    expect(discarded({ view, mine: more })).toEqual(view);
  });

  test("a view that leaves tasks out can be cleared, and nothing else of it goes", () => {
    const view = withIssuesView({}, { layout: "list", labels: ["bug"], done: "hidden" });
    expect(isFiltered(view)).toBe(true);
    const cleared = withIssuesView(view, NO_FILTERS);
    expect(isFiltered(cleared)).toBe(false);
    expect(cleared.layout).toBe("list");
  });

  test("the one opened last of all opens, unless another is chosen, and one that is gone is the person's own", () => {
    const mine = named(MY_VIEW, { private: true });
    const tabs = [named("a", { open: true }), mine, named("b", { open: true, last: true })];
    expect(openViewId(tabs, undefined)).toBe("b");
    expect(openViewId(tabs, "a")).toBe("a");
    expect(openViewId(tabs, MY_VIEW)).toBe(MY_VIEW);
    expect(openViewId(tabs, "gone")).toBe(MY_VIEW);
    expect(openViewId([mine], undefined)).toBe(MY_VIEW);
  });

  test("a view opens over its project, and a link to a project's board over that one", () => {
    const over = (project: string) => withIssuesView({}, { project, github: "has:pr" });
    const tabs = [
      named(MY_VIEW, { last: true }),
      named("p", { projectId: "p1", view: over("p1"), mine: over("p1"), open: true }),
      named("q", { projectId: "p2", view: over("p2"), mine: over("p1") }),
    ];
    expect(tasksOpenOn(tabs, {})).toEqual({ id: MY_VIEW, project: "", github: "", assignedToMe: false });
    expect(tasksOpenOn(tabs, { view: "p" })).toMatchObject({ id: "p", project: "p1", github: "has:pr" });
    expect(tasksOpenOn(tabs, { view: "p", project: "all" }).project).toBe("");
    expect(tasksOpenOn(tabs, { project: "p1" }).id).toBe("p");
    // Never opened: the person's own, over it.
    expect(tasksOpenOn(tabs, { project: "p2" })).toMatchObject({ id: MY_VIEW, project: "p2", github: "" });
    expect(projectShown("none", "p1")).toBe("none");
  });

  test("another project is a change to the view, taken back by Discard", () => {
    const view = withIssuesView({}, { project: "p1" });
    const mine = withIssuesView(view, { project: "" });
    expect(isViewChanged({ view, mine })).toBe(true);
    expect(discarded({ view, mine }).project).toBe("p1");
  });

  test("a project's GitHub mark: for who may connect it or sees its board, in each state", () => {
    const board = { mode: "inbound", items: [{ repository: "example/a" }, { repository: "example/a" }] };
    const on = { state: "active", mode: "two-way", failed: false, repositories: ["example/b"] };
    expect(projectSync(false, null, null)).toBeNull();
    expect(projectSync(false, null, undefined)).toBeNull();
    expect(projectSync(true, undefined, null)).toMatchObject({ state: "loading", says: ["common.loading"] });
    expect(projectSync(true, null, null)).toMatchObject({ state: "off", says: ["githubApp.notConnected"] });
    expect(projectSync(false, null, board)).toEqual({
      state: "working",
      says: ["githubApp.state_active", "githubApp.syncTitles.inbound"] as never,
      repositories: ["example/a"],
    });
    expect(projectSync(true, on, null)).toMatchObject({ state: "working", repositories: ["example/b"] });
    expect(projectSync(true, { ...on, state: "completed" }, null)?.state).toBe("working");
    expect(projectSync(true, { ...on, state: "paused" }, null)?.state).toBe("paused");
    expect(projectSync(true, { ...on, state: "disconnected" }, null)?.state).toBe("off");
    // A sync that failed says so whatever else it is.
    expect(projectSync(true, { ...on, state: "paused", failed: true }, null)).toMatchObject({
      state: "attention",
      says: ["githubApp.syncTitles.failed", "githubApp.syncTitles.two-way"],
    });
  });

  test("folds and widths never change a view; any other part does, and Discard keeps the person's own", () => {
    const with_ = (over: Partial<IssuesView>) => named("a", { mine: { ...ISSUES_VIEW_DEFAULT, ...over } });
    expect(isViewChanged(with_({ collapsed: ["high"], widths: { title: 300 } }))).toBe(false);
    expect(isViewChanged(with_({ sort: "due", sorts: [{ by: "due", desc: false }] }))).toBe(true);
    // A part this app doesn't know yet counts too, whatever the order its keys came in.
    const later = (order: object) => ({ ...ISSUES_VIEW_DEFAULT, later: [order] }) as IssuesView;
    const pair = (a: object, b: object) => named("a", { view: later(a), mine: later(b) });
    expect(isViewChanged(pair({ by: "due", desc: true }, { desc: true, by: "due" }))).toBe(false);
    expect(isViewChanged(pair({ by: "due", desc: true }, { by: "due", desc: false }))).toBe(true);
    expect(discarded(with_({ sort: "due", sorts: [{ by: "due", desc: false }], widths: { title: 300 } }))).toEqual({
      ...ISSUES_VIEW_DEFAULT,
      widths: { title: 300 },
    });
  });
});
