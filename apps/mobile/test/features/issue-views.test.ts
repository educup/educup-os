import { describe, expect, test } from "bun:test";
import type { IssuesView, NamedIssuesView } from "@agenteschat/client";
import { discarded, hasViews, isViewChanged, MY_VIEW, openViewId, viewsOf } from "@agenteschat/client/lib/issue-views";
import { ISSUES_VIEW_DEFAULT, withIssuesView } from "@agenteschat/client/lib/issues-view";
import { isFiltered, lookOf, NO_FILTERS } from "../../src/features/issues/logic";

const own = { board: false, bySprint: false, sprint: "", who: "" };
const named = (id: string, over: Partial<NamedIssuesView> = {}): NamedIssuesView => ({
  id,
  projectId: null,
  name: id,
  private: false,
  view: ISSUES_VIEW_DEFAULT,
  mine: ISSUES_VIEW_DEFAULT,
  open: false,
  ...over,
});

describe("the named views of Tasks on the phone", () => {
  test("with none open the screen looks as the person left it, and that is what a new view keeps", () => {
    expect(lookOf(null, own)).toEqual({ ...ISSUES_VIEW_DEFAULT, layout: "list" });
    expect(lookOf(null, { board: true, bySprint: true, sprint: "current", who: "person:u1" })).toEqual({
      ...ISSUES_VIEW_DEFAULT,
      group: "sprint",
      sprints: ["current"],
      assignees: ["person:u1"],
    });
  });

  test("an open one decides everything, whatever was picked before", () => {
    const view = withIssuesView({}, { layout: "board", priorities: ["high"] });
    expect(lookOf(view, { ...own, who: "none", sprint: "next" })).toEqual(view);
  });

  test("a view that leaves tasks out can be cleared, and nothing else of it goes", () => {
    const view = withIssuesView({}, { layout: "list", labels: ["bug"], done: "hidden" });
    expect(isFiltered(view)).toBe(true);
    const cleared = withIssuesView(view, NO_FILTERS);
    expect(isFiltered(cleared)).toBe(false);
    expect(cleared.layout).toBe("list");
  });

  test("the one opened last opens, unless another is chosen; one that is gone is the person's own", () => {
    const tabs = [named("a"), named("b", { open: true })];
    expect(openViewId(tabs, undefined)).toBe("b");
    expect(openViewId(tabs, "a")).toBe("a");
    expect(openViewId(tabs, MY_VIEW)).toBe(MY_VIEW);
    expect(openViewId(tabs, "gone")).toBe(MY_VIEW);
    expect(openViewId([], undefined)).toBe(MY_VIEW);
  });

  test("each place has its own, and the tasks with no project have none", () => {
    const all = [named("a"), named("p", { projectId: "p1" })];
    expect(viewsOf(all, "").map((v) => v.id)).toEqual(["a"]);
    expect(viewsOf(all, "p1").map((v) => v.id)).toEqual(["p"]);
    expect(viewsOf(all, "none")).toEqual([]);
    expect(hasViews("none")).toBe(false);
  });

  test("folds and widths never change a view; any other part does, and Discard keeps the person's own", () => {
    const with_ = (over: Partial<IssuesView>) => named("a", { mine: { ...ISSUES_VIEW_DEFAULT, ...over } });
    expect(isViewChanged(with_({ collapsed: ["high"], widths: { title: 300 } }))).toBe(false);
    expect(isViewChanged(with_({ sort: "due" }))).toBe(true);
    // A part this app doesn't know yet counts too, whatever the order its keys came in.
    const later = (order: object) => ({ ...ISSUES_VIEW_DEFAULT, later: [order] }) as IssuesView;
    const pair = (a: object, b: object) => named("a", { view: later(a), mine: later(b) });
    expect(isViewChanged(pair({ by: "due", desc: true }, { desc: true, by: "due" }))).toBe(false);
    expect(isViewChanged(pair({ by: "due", desc: true }, { by: "due", desc: false }))).toBe(true);
    expect(discarded(with_({ sort: "due", widths: { title: 300 } }))).toEqual({
      ...ISSUES_VIEW_DEFAULT,
      widths: { title: 300 },
    });
  });
});
