/**
 * Test fake — Tasks' views (ADR 0333, `/issue-views`): the named ones over `state.issueViews`, "My view" over
 * `state.issuesView` (as I have it) and `state.ownView` (the rest). What I change is in `mine` until it is saved.
 */
import type { ApiClient, IssuesView, NamedIssuesView } from "@agenteschat/client";
import { MY_VIEW } from "@agenteschat/client/lib/issue-views";
import { ISSUES_VIEW_DEFAULT } from "@agenteschat/client/lib/issues-view";
import { MockNotFoundError } from "./context";

type Views = Pick<ApiClient["issues"], "views" | "createView" | "updateView" | "deleteView" | "keepView" | "openView">;
interface State {
  issueViews?: NamedIssuesView[];
  issuesView?: IssuesView;
  ownView?: { name?: string; view?: IssuesView; index?: number; last?: boolean };
}

const projectIdOf = (view: IssuesView) => (view.project && view.project !== "none" ? view.project : null);

export function createFakeIssueViews(state: State, record: (method: string, ...args: unknown[]) => void): Views {
  const named = () => {
    state.issueViews ??= [];
    return state.issueViews;
  };
  const own = (): NamedIssuesView => {
    const mine = state.issuesView ?? ISSUES_VIEW_DEFAULT;
    const { name = "", view = mine, last = false } = state.ownView ?? {};
    return { id: MY_VIEW, projectId: projectIdOf(view), name, private: true, view, mine, open: false, last };
  };
  const all = () => {
    const index = state.ownView?.index ?? 0;
    return [...named().slice(0, index), own(), ...named().slice(index)];
  };
  const one = (id: string) => {
    const view = all().find((v) => v.id === id);
    if (!view) throw new MockNotFoundError("view");
    return view;
  };
  return {
    views: async () => {
      const tabs = structuredClone(all());
      const opened = tabs.find((v) => v.last) ?? tabs.find((v) => v.open && !v.projectId);
      return tabs.map((v) => ({ ...v, last: v.id === (opened?.id ?? MY_VIEW) }));
    },
    createView: async (_orgId, input) => {
      record("issues.createView", input);
      const made: NamedIssuesView = {
        ...input,
        id: crypto.randomUUID(),
        projectId: projectIdOf(input.view),
        mine: input.view,
        open: false,
        last: false,
      };
      named().push(structuredClone(made));
      return structuredClone(made);
    },
    updateView: async (_orgId, viewId, { move, view, ...patch }) => {
      record("issues.updateView", viewId, { ...patch, ...(view ? { view } : {}), ...(move ? { move } : {}) });
      one(viewId);
      if (viewId === MY_VIEW) {
        if (view) state.issuesView = structuredClone(view);
        state.ownView = { ...state.ownView, ...patch, ...(view ? { view: undefined } : {}) };
      } else {
        const now = named().find((v) => v.id === viewId);
        if (now)
          Object.assign(
            now,
            structuredClone({ ...patch, ...(view ? { view, mine: view, projectId: projectIdOf(view) } : {}) }),
          );
      }
      if (move) {
        const ids = all().map((v) => v.id);
        const from = ids.indexOf(viewId);
        const to = from + (move === "left" ? -1 : 1);
        const other = ids[to];
        if (other !== undefined) {
          ids[to] = viewId;
          ids[from] = other;
          state.ownView = { ...state.ownView, index: ids.indexOf(MY_VIEW) };
          named().sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
        }
      }
      return structuredClone(one(viewId));
    },
    deleteView: async (_orgId, viewId) => {
      record("issues.deleteView", viewId);
      const gone = named().find((v) => v.id === viewId);
      if (!gone) throw new MockNotFoundError("view");
      state.issueViews = named().filter((v) => v !== gone);
    },
    keepView: async (_orgId, viewId, view) => {
      record("issues.keepView", viewId, view);
      if (viewId === MY_VIEW) {
        state.ownView = { ...state.ownView, view: state.ownView?.view ?? structuredClone(one(MY_VIEW).view) };
        state.issuesView = structuredClone(view);
      } else {
        const now = named().find((v) => v.id === viewId);
        if (!now) throw new MockNotFoundError("view");
        now.mine = structuredClone(view);
      }
      return structuredClone(one(viewId));
    },
    openView: async (_orgId, view) => {
      record("issues.openView", view.id);
      state.ownView = { ...state.ownView, last: view.id === MY_VIEW };
      for (const v of named()) {
        v.last = v.id === view.id;
        if (v.projectId === view.projectId) v.open = v.last;
      }
    },
  };
}
