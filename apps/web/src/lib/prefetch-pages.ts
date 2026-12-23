import {
  type ApiClient,
  artifactListQuery,
  calendarQuery,
  driveFoldersQuery,
  issueColumnsQuery,
  issueListQuery,
  issueProjectsQuery,
  issueSprintsQuery,
  issuesViewQuery,
  missionListQuery,
  notificationListQuery,
  threadListQuery,
} from "@agenteschat/client";
import type { membershipIn } from "@agenteschat/client/lib/guards";
import type { InboxFilter } from "@agenteschat/client/lib/notifications";
import type { QueryClient } from "@tanstack/react-query";
import {
  calendarOpensOn,
  calendarReads,
  driveFilters,
  inboxOpensOn,
  inboxReads,
  MISSIONS_ACTIVE,
  MISSIONS_WAITING_YOU,
  threadsOpenOn,
} from "@/pages/opens-on";
import type { ThreadsTab } from "@/pages/thread-tabs";

/**
 * What a page of the workspace opens with, asked for by its route's loader: on its link's hover or focus, and on the
 * click beside the page's code instead of after it. The same queries as the page's own hooks, so the page finds them
 * fresh or on their way and asks for nothing twice. Only the lists its first screen draws from: what the shell already
 * reads (the people, the channels, the counts: `prefetchShell`) isn't here. Reads alone: none marks anything as seen.
 */
interface Ask {
  context: { queryClient: QueryClient; api: ApiClient; membership?: ReturnType<typeof membershipIn> };
  params: { orgId: string };
  cause: "preload" | "enter" | "stay";
}

/**
 * A read asked ahead: never awaited, and its failure is nobody's news. `meta.ahead` keeps the end of a session from
 * sending someone to the sign-in for passing over a link (`query-client.ts`), and `quiet` the progress bar from showing;
 * the page, once open, takes the read as its own and says how it went.
 */
const ahead = <Q extends object>(query: Q) => ({ ...query, meta: { ahead: true, quiet: true } });

function opening({ context, params, cause }: Ask, ask: (qc: QueryClient, api: ApiClient, orgId: string) => void) {
  // The page is open already and only its address changed: it asks for what it needs itself.
  if (cause === "stay") return;
  // Not a member, or a suspended workspace: its screen says so, and no page opens.
  if (!context.membership || context.membership.standing?.state === "suspended") return;
  ask(context.queryClient, context.api, params.orgId);
}

export const prefetchThreads = (route: Ask, search: { tab?: ThreadsTab; channel?: string }) =>
  opening(route, (qc, api, orgId) => {
    const opens = threadsOpenOn(search);
    if (opens.tab === "missions") {
      void qc.prefetchQuery(ahead(missionListQuery(api, orgId, { status: "open" })));
      void qc.prefetchQuery(ahead(missionListQuery(api, orgId, { status: "closed" })));
    } else void qc.prefetchInfiniteQuery(ahead(threadListQuery(api, orgId, opens)));
  });

export const prefetchTasks = (route: Ask, search: { project?: string; scope?: "mine" }) =>
  opening(route, (qc, api, orgId) => {
    void qc.prefetchQuery(ahead(issuesViewQuery(api, orgId)));
    void qc.prefetchQuery(ahead(issueColumnsQuery(api, orgId)));
    void qc.prefetchQuery(ahead(issueListQuery(api, orgId, "", search.project, search.scope === "mine")));
    void qc.prefetchQuery(ahead(issueProjectsQuery(api, orgId)));
    void qc.prefetchQuery(ahead(issueSprintsQuery(api, orgId)));
  });

export const prefetchDrive = (route: Ask, search: { folder?: string; in?: string }) =>
  opening(route, (qc, api, orgId) => {
    const filters = driveFilters({ folder: search.folder ?? null, channelIds: search.in ? [search.in] : [] });
    void qc.prefetchInfiniteQuery(ahead(artifactListQuery(api, orgId, filters)));
    void qc.prefetchQuery(ahead(driveFoldersQuery(api, orgId)));
  });

export const prefetchCalendar = (route: Ask, search: { day?: string }) =>
  opening(route, (qc, api, orgId) => {
    const now = new Date();
    const { view, focus } = calendarOpensOn(search.day, now);
    const { range, soon } = calendarReads(view, focus, now);
    void qc.prefetchQuery(ahead(calendarQuery(api, orgId, ...range)));
    void qc.prefetchQuery(ahead(calendarQuery(api, orgId, ...soon)));
  });

export const prefetchInbox = (
  route: Ask,
  search: {
    view?: "threads";
    tab?: ThreadsTab;
    channel?: string;
    open?: string;
    filter?: InboxFilter;
    scope?: string;
    approval?: string;
    agent?: string;
  },
) => {
  if (search.view === "threads") return prefetchThreads(route, search);
  // One notification, opened where it belongs: another page's reads.
  if (search.open) return;
  opening(route, (qc, api, orgId) => {
    const list = inboxReads(inboxOpensOn(search), search.scope ?? "");
    void qc.prefetchInfiniteQuery(ahead(notificationListQuery(api, orgId, ...list)));
  });
};

/** Home waits for these before it says anything is or isn't waiting (`HomePage`); its other tiles come as they do. */
export const prefetchHome = (route: Ask) =>
  opening(route, (qc, api, orgId) => {
    void qc.prefetchInfiniteQuery(ahead(notificationListQuery(api, orgId, "waiting")));
    void qc.prefetchInfiniteQuery(ahead(notificationListQuery(api, orgId, "all")));
    void qc.prefetchQuery(ahead(missionListQuery(api, orgId, MISSIONS_WAITING_YOU)));
    void qc.prefetchQuery(ahead(missionListQuery(api, orgId, MISSIONS_ACTIVE)));
  });
