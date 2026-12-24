import { createFileRoute, redirect } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { openSearch } from "@/lib/open-param";
import { prefetchThreads } from "@/lib/prefetch-pages";
import { ThreadsPage } from "@/pages/ThreadsPage";
import { THREAD_TABS, type ThreadsTab } from "@/pages/thread-tabs";

/** The page's address: its tab, its channel and the thread open beside it. */
const threadsSearch = (
  search: Record<string, unknown>,
): { tab?: ThreadsTab | "missions"; channel?: string; open?: string | number } => ({
  ...openSearch(search),
  ...(search.tab === "missions" || THREAD_TABS.includes(search.tab as ThreadsTab)
    ? { tab: search.tab as ThreadsTab | "missions" }
    : {}),
  ...(typeof search.channel === "string" && search.channel ? { channel: search.channel } : {}),
});

/**
 * Threads: `?tab=`, `?channel=` (from a channel's "Threads (N)") and `?open=` (a thread's details). `?tab=missions`, where
 * the missions were, goes on to their page.
 */
export const Route = createFileRoute("/org/$orgId/threads/")({
  validateSearch: threadsSearch,
  beforeLoad: ({ params, search }) => {
    if (search.tab === "missions")
      throw redirect({ to: "/org/$orgId/missions", params, search: { channel: search.channel }, replace: true });
  },
  loader: (route) => {
    const { tab, ...rest } = threadsSearch(route.location.search);
    return prefetchThreads(route, { ...rest, ...(tab && tab !== "missions" ? { tab } : {}) });
  },
  component: function Threads() {
    const { tab, channel } = Route.useSearch();
    return (
      <Main>
        <ThreadsPage
          key={`${tab ?? ""}:${channel ?? ""}`}
          initialTab={tab === "missions" ? undefined : tab}
          initialChannel={channel}
        />
      </Main>
    );
  },
});
