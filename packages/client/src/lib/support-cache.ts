import { hashKey, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import type { Account, Accounts, Filters, Page, Target } from "./support-types";

// Recent views only live in the signed-in client's memory. The account directory,
// collaboration, contact lookups, panels and approvals are always read afresh.
export const recentView = { staleTime: 15_000, gcTime: 45_000, retry: false } as const;
export const deskKeys = (orgId: string, userId: string) => ["support-desk", orgId, userId];
export const accessKey = (a: Account) => hashKey([a.connectionId, a.appId, a.revision, a.policy]);

/** A fresh directory is required on every visit. Discard results for any access that ended or changed. */
export function reconcileViews(qc: QueryClient, org: string, user: string, accounts?: Accounts) {
  const allowed = new Set(accounts?.items.filter((a) => a.enabled && a.policy).map(accessKey));
  qc.removeQueries({
    queryKey: deskKeys(org, user),
    type: "inactive",
    predicate: ({ queryKey: k }) => k[3] === "view" && !allowed.has(String(k[4])),
  });
}

/** Large queues and histories can contain many pages. Bound the inactive set even on rapid keyboard navigation. */
export function trimViews(qc: QueryClient, identity: readonly string[], opening: readonly unknown[]) {
  const keep = hashKey([...identity, ...opening]);
  const idle = qc.getQueryCache().findAll({
    queryKey: identity,
    predicate: (q) => !q.getObserversCount() && q.queryHash !== keep,
  });
  if (idle.length <= 12) return;
  for (const q of idle.sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt).slice(12)) {
    qc.getQueryCache().remove(q);
  }
}

/** After the server confirms a read, change only that exact revision in each matching list. */
export function reflectRead(qc: QueryClient, identity: readonly string[], target: Target) {
  const matches = (row: Page["items"][number]) =>
    row.externalId === target.externalId && row.version === target.version && row.unread;
  for (const [key, data] of qc.getQueriesData<InfiniteData<Page>>({ queryKey: [...identity, "queue"] })) {
    const state = qc.getQueryState(key);
    // A late acknowledgement must not make a failed or invalidated list fresh.
    if (
      !data ||
      state?.status !== "success" ||
      state.isInvalidated ||
      !data.pages.some((page) => page.items.some(matches))
    )
      continue;
    const unreadOnly = (key.at(-1) as Filters).unread;
    const pages = data.pages.map((page) => {
      if (!page.items.some(matches)) return page;
      const items = unreadOnly
        ? page.items.filter((row) => !matches(row))
        : page.items.map((row) => (matches(row) ? { ...row, unread: false } : row));
      return { ...page, items };
    });
    qc.setQueryData(key, { ...data, pages }, { updatedAt: state.dataUpdatedAt });
  }
}
