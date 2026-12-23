import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { LoadingList } from "@/components/Loading";
import { Main } from "@/components/Main";
import { OpeningNotification } from "@/components/NotificationOpen";
import { prefetchInbox } from "@/lib/prefetch-pages";
import { notificationsSearch } from "@/lib/push-open";
import { NotificationsPage } from "@/pages/NotificationsPage";
import { inboxOpensOn } from "@/pages/opens-on";
import { THREAD_TABS } from "@/pages/thread-tabs";

/** The inbox's address, or the threads' in its place. */
const inboxSearch = (
  search: Record<string, unknown>,
): ReturnType<typeof notificationsSearch> & {
  scope?: string;
  view?: "threads";
  tab?: (typeof THREAD_TABS)[number];
  channel?: string;
} =>
  search.view === "threads"
    ? {
        view: "threads",
        filter: notificationsSearch(search).filter,
        scope:
          typeof search.scope === "string" &&
          /^(threads|tracked|channel:[\w-]+|(?:user|agent)(?::[\w-]+)?)$/.test(search.scope)
            ? search.scope
            : undefined,
        open: typeof search.open === "string" ? search.open : undefined,
        tab: THREAD_TABS.find((tab) => tab === search.tab),
        channel: typeof search.channel === "string" ? search.channel : undefined,
      }
    : {
        ...notificationsSearch(search),
        scope:
          typeof search.scope === "string" &&
          /^(threads|tracked|channel:[\w-]+|(?:user|agent)(?::[\w-]+)?)$/.test(search.scope)
            ? search.scope
            : undefined,
      };

/**
 * The inbox: one place for everything that involves me. `?open=<id>` opens that notification where the inbox would (a
 * click on a browser notification, ADR 0071), in place of this page; `?filter=` starts it on a filter and `?approval=`
 * on a request.
 */
export const Route = createFileRoute("/org/$orgId/notifications")({
  validateSearch: inboxSearch,
  loader: (route) => prefetchInbox(route, inboxSearch(route.location.search)),
  component: NotificationsRoute,
});

const ThreadsPage = lazy(() => import("@/pages/ThreadsPage").then((m) => ({ default: m.ThreadsPage })));

function NotificationsRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  if (search.view === "threads")
    return (
      <Main>
        <Suspense fallback={<LoadingList count={5} />}>
          <ThreadsPage
            key={`${search.tab ?? ""}:${search.channel ?? ""}`}
            returnFilter={search.filter}
            returnScope={search.scope}
            initialTab={search.tab}
            initialChannel={search.channel}
          />
        </Suspense>
      </Main>
    );
  const { open, filter, approval, agent } = search;
  return (
    <Main>
      {open ? (
        <OpeningNotification id={open} />
      ) : (
        <NotificationsPage
          key={`${approval ?? ""}:${agent ?? ""}`}
          filter={inboxOpensOn(search)}
          scopeValue={search.scope ?? ""}
          onScope={(scope) =>
            void navigate({
              search: { scope: scope || undefined, filter: scope === "tracked" ? "all" : filter },
              replace: true,
              resetScroll: false,
            })
          }
          approvalId={approval}
          agentId={agent}
          onFilterChange={(next) =>
            void navigate({
              search: { scope: search.scope, filter: next === "forYou" ? undefined : next },
              replace: true,
              resetScroll: false,
            })
          }
        />
      )}
    </Main>
  );
}
