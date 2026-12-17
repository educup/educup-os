import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { OpeningNotification } from "@/components/NotificationOpen";
import { notificationsSearch } from "@/lib/push-open";
import { NotificationsPage } from "@/pages/NotificationsPage";
import { ThreadsPage } from "@/pages/ThreadsPage";
import { THREAD_TABS } from "@/pages/thread-tabs";

/**
 * The inbox: one place for everything that involves me. `?open=<id>` opens that notification where the inbox would (a
 * click on a browser notification, ADR 0071), in place of this page; `?filter=` starts it on a filter and `?approval=`
 * on a request.
 */
export const Route = createFileRoute("/org/$orgId/notifications")({
  validateSearch: (
    search: Record<string, unknown>,
  ): ReturnType<typeof notificationsSearch> & {
    view?: "threads";
    tab?: (typeof THREAD_TABS)[number];
    channel?: string;
  } =>
    search.view === "threads"
      ? {
          view: "threads",
          open: typeof search.open === "string" ? search.open : undefined,
          tab: THREAD_TABS.find((tab) => tab === search.tab),
          channel: typeof search.channel === "string" ? search.channel : undefined,
        }
      : notificationsSearch(search),
  component: NotificationsRoute,
});

function NotificationsRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  if (search.view === "threads")
    return (
      <Main>
        <ThreadsPage
          key={`${search.tab ?? ""}:${search.channel ?? ""}`}
          initialTab={search.tab}
          initialChannel={search.channel}
        />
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
          filter={filter ?? (approval || agent ? "all" : "forYou")}
          approvalId={approval}
          agentId={agent}
          onFilterChange={(next) =>
            void navigate({ search: next === "forYou" ? {} : { filter: next }, replace: true, resetScroll: false })
          }
        />
      )}
    </Main>
  );
}
