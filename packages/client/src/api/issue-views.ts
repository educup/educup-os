import { type QueryClient, queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isUuid } from "../lib/format";
import { ISSUES_VIEW_DEFAULT, type IssuesViewChange, withIssuesView } from "../lib/issues-view";
import type { ApiClient } from "./client";
import { useApi } from "./context";
import { keys } from "./keys";
import type { IssuesView, NamedIssuesView, NamedIssuesViewInput, NamedIssuesViewPatch } from "./types";

/** Whole even from a server, or a snapshot on this device, of before a part of a view: its project was its place. */
const whole = (v: NamedIssuesView): NamedIssuesView => {
  const filled = (view: Partial<IssuesView>) => withIssuesView({ project: v.projectId ?? "", ...view }, {});
  return { ...v, view: filled(v.view), mine: filled(v.mine) };
};

const allWhole = (views: NamedIssuesView[]) => views.map(whole);

/** Tasks' views (ADR 0333), mine among the named ones, in the tabs' order. */
export const issueViewsQuery = (api: ApiClient, orgId: string) =>
  queryOptions({
    queryKey: keys.issueViews(orgId),
    queryFn: () => api.issues.views(orgId),
    select: allWhole,
    staleTime: 60_000,
  });
export const useIssueViews = (orgId: string) => useQuery(issueViewsQuery(useApi(), orgId));

const saving = (orgId: string) => ["issue-views", orgId];

export type IssueViewAction =
  | ({ type: "create" } & NamedIssuesViewInput)
  | ({ type: "update"; viewId: string } & NamedIssuesViewPatch)
  | { type: "keep"; viewId: string; view: IssuesView }
  | { type: "open"; view: Pick<NamedIssuesView, "id" | "projectId"> }
  | { type: "delete"; viewId: string };

/** The list as it will be once the server has done it. */
function after(views: NamedIssuesView[], action: IssueViewAction): NamedIssuesView[] {
  switch (action.type) {
    case "create":
      return views;
    case "keep":
      return views.map((v) => (v.id === action.viewId ? { ...v, mine: action.view } : v));
    case "open": {
      const { id, projectId } = action.view;
      return views.map((v) => ({ ...v, last: v.id === id, open: v.projectId === projectId ? v.id === id : v.open }));
    }
    case "delete":
      return views.filter((v) => v.id !== action.viewId);
    case "update": {
      const { name, view, private: own, move } = action;
      const next = views.map((v) =>
        v.id === action.viewId
          ? {
              ...v,
              ...(name === undefined ? {} : { name }),
              ...(own === undefined ? {} : { private: own }),
              ...(view ? { view, mine: view, projectId: isUuid(view.project) ? view.project : null } : {}),
            }
          : v,
      );
      const from = next.findIndex((v) => v.id === action.viewId);
      const to = move === "left" ? from - 1 : from + 1;
      const tab = next[from];
      const other = next[to];
      if (move && tab && other) {
        next[to] = tab;
        next[from] = other;
      }
      return next;
    }
  }
}

/**
 * Everything done to the named views: shown at once and sent one at a time, so a change kept just before "Save" never
 * arrives after it. A refusal brings back what the server has.
 */
export function useIssueViewAction(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const key = keys.issueViews(orgId);
  return useMutation({
    mutationKey: saving(orgId),
    scope: { id: `issue-views:${orgId}` },
    mutationFn: async (action: IssueViewAction): Promise<NamedIssuesView | undefined> => {
      switch (action.type) {
        case "create": {
          const { type: _type, ...input } = action;
          return whole(await api.issues.createView(orgId, input));
        }
        case "update": {
          const { type: _type, viewId, ...patch } = action;
          return whole(await api.issues.updateView(orgId, viewId, patch));
        }
        case "keep":
          return whole(await api.issues.keepView(orgId, action.viewId, action.view));
        case "open":
          // Only remembered for next time: one deleted meanwhile is nothing to tell.
          await api.issues.openView(orgId, action.view).catch(() => undefined);
          return;
        case "delete":
          await api.issues.deleteView(orgId, action.viewId);
          return;
      }
    },
    onMutate: (action) => {
      void qc.cancelQueries({ queryKey: key });
      qc.setQueryData<NamedIssuesView[]>(key, (views) => views && after(views, action));
    },
    onError: () => void qc.invalidateQueries({ queryKey: key }),
    onSettled: () => {
      // What someone else changed while mine were on their way (`applyIssueViewsEvent`).
      if (qc.isMutating({ mutationKey: saving(orgId) }) <= 1 && qc.getQueryState(key)?.isInvalidated)
        void qc.invalidateQueries({ queryKey: key });
    },
    onSuccess: (made, action) => {
      // There before anyone goes to it.
      if (action.type === "create" && made)
        qc.setQueryData<NamedIssuesView[]>(key, (views) => [...(views ?? []).filter((v) => v.id !== made.id), made]);
    },
  });
}

/** Changes how I look at a view (`null`: back to the default look, over the same tasks), for me alone until I save it. */
export function useKeepIssueView(orgId: string) {
  const qc = useQueryClient();
  const { mutate } = useIssueViewAction(orgId);
  return (viewId: string, change: IssuesViewChange | null) => {
    // From the latest on screen, so two quick changes never undo each other.
    const found = qc.getQueryData<NamedIssuesView[]>(keys.issueViews(orgId))?.find((v) => v.id === viewId);
    if (!found) return;
    const now = whole(found).mine;
    const { project, github } = now;
    mutate({ type: "keep", viewId, view: withIssuesView(now, change ?? { ...ISSUES_VIEW_DEFAULT, project, github }) });
  };
}

/** A view I have was made, changed or deleted, by someone else or by me on any device. */
export function applyIssueViewsEvent(qc: QueryClient, orgId: string, event: { type: string }) {
  if (event.type !== "issue.views") return;
  // Read once mine on their way have answered: before that the list could come back without them.
  const refetchType = qc.isMutating({ mutationKey: saving(orgId) }) ? "none" : "active";
  void qc.invalidateQueries({ queryKey: keys.issueViews(orgId), refetchType });
}
