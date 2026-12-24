/**
 * Test fake — Tasks' named views (ADR 0333, `/issue-views`), over `state.issueViews`: what I change on one is in its
 * `mine` until it is saved in `view`.
 */
import type { ApiClient, NamedIssuesView } from "@agenteschat/client";
import { MockNotFoundError } from "./context";

type Views = Pick<ApiClient["issues"], "views" | "createView" | "updateView" | "deleteView" | "keepView" | "openView">;

export function createFakeIssueViews(
  state: { issueViews?: NamedIssuesView[] },
  record: (method: string, ...args: unknown[]) => void,
): Views {
  const all = () => {
    state.issueViews ??= [];
    return state.issueViews;
  };
  const one = (id: string) => {
    const view = all().find((v) => v.id === id);
    if (!view) throw new MockNotFoundError("view");
    return view;
  };
  return {
    views: async () => structuredClone(all()),
    createView: async (_orgId, input) => {
      record("issues.createView", input);
      const made: NamedIssuesView = { ...input, id: crypto.randomUUID(), mine: input.view, open: false };
      all().push(structuredClone(made));
      return structuredClone(made);
    },
    updateView: async (_orgId, viewId, { move, view, ...patch }) => {
      record("issues.updateView", viewId, { ...patch, ...(view ? { view } : {}), ...(move ? { move } : {}) });
      const now = one(viewId);
      Object.assign(now, structuredClone({ ...patch, ...(view ? { view, mine: view } : {}) }));
      if (move) {
        const place = all().filter((v) => v.projectId === now.projectId);
        const other = place[place.indexOf(now) + (move === "left" ? -1 : 1)];
        const [a, b] = [all().indexOf(now), other ? all().indexOf(other) : -1];
        if (other) [all()[a], all()[b]] = [other, now];
      }
      return structuredClone(now);
    },
    deleteView: async (_orgId, viewId) => {
      record("issues.deleteView", viewId);
      one(viewId);
      state.issueViews = all().filter((v) => v.id !== viewId);
    },
    keepView: async (_orgId, viewId, view) => {
      record("issues.keepView", viewId, view);
      const now = one(viewId);
      now.mine = structuredClone(view);
      return structuredClone(now);
    },
    openView: async (_orgId, projectId, viewId) => {
      record("issues.openView", projectId, viewId);
      for (const v of all()) if (v.projectId === projectId) v.open = v.id === viewId;
    },
  };
}
