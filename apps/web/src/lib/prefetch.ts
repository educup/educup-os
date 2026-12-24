import {
  type ApiClient,
  agentDetailQuery,
  agentGroupsQuery,
  agentsQuery,
  type Channel,
  channelMembersQuery,
  channelsQuery,
  channelThreadsQuery,
  consultationsQuery,
  conversationKept,
  type DirectMessage,
  dmsQuery,
  followUpsQuery,
  formerAgentsQuery,
  isBooting,
  keys,
  membersQuery,
  messagesQuery,
  pinsQuery,
  readBoot,
  rolesQuery,
  routinesQuery,
  sidebarItemsQuery,
  type ThreadInfo,
  talkAsksQuery,
  usageQuery,
} from "@agenteschat/client";
import { opensInConversation } from "@agenteschat/client/lib/threads";
import type { QueryClient } from "@tanstack/react-query";
import { preloadConversationChunk } from "@/components/ConversationPool";
import { ahead, type ConversationPlace } from "@/lib/ahead";
import { hydrateSavedChat } from "@/lib/snapshot-store";

/** Filter passed to `useArtifacts` for a conversation's recent-files sidebar section (skips expensive Drive counts). */
export const recentFilesFilters = (channelId: string) => ({ channelId, limit: 5, counts: false as const });

/**
 * Route loaders' reads: they run on the navigation itself and before it, while the pointer rests on a link or presses
 * it (`useAheadOfPress`), are never awaited by the page (it shows at once and fills in), and ask only for what isn't
 * fresh in the cache already. `early`: before the navigation, when a read's failure is nobody's news.
 */

/**
 * What the workspace's shell draws from before anything in it shows (the sidebar's lists, and the people and agents
 * every row names), asked for in one boot request (ADR 0268) alongside the few lists outside boot.
 */
export function prefetchShell(qc: QueryClient, api: ApiClient, orgId: string) {
  if (api.orgs.boot) {
    void readBoot(qc, api, orgId);
  } else {
    void qc.prefetchQuery(channelsQuery(api, orgId));
    void qc.prefetchQuery(dmsQuery(api, orgId));
    void qc.prefetchQuery(membersQuery(api, orgId));
    void qc.prefetchQuery(agentsQuery(api, orgId));
    void qc.prefetchQuery(formerAgentsQuery(api, orgId));
    void qc.prefetchQuery(rolesQuery(api, orgId));
  }
  // After the page's own loader, which the router starts right after this one: its messages are asked for first.
  queueMicrotask(() => {
    // A channel in a sector (ADR 0240) would show under Canais until the sectors are in.
    void qc.prefetchQuery(agentGroupsQuery(api, orgId));
    void qc.prefetchQuery(sidebarItemsQuery(api, orgId));
    // The approvals level in them decides whether a line promises that sensitive actions ask (`asksLine`): known before
    // such a screen opens, it never shows a promise it then takes back.
    void qc.prefetchQuery({ queryKey: keys.settings(orgId), queryFn: () => api.orgs.settings(orgId) });
  });
}

/** What a conversation opens with, all at once instead of one after another. */
export function prefetchConversation(
  qc: QueryClient,
  api: ApiClient,
  orgId: string,
  channelId: string,
  early = false,
  { messages = true }: { messages?: boolean } = {},
): Promise<unknown> {
  hydrateSavedChat(orgId, channelId);
  const as = <Q extends object>(query: Q): Q => (early ? ahead(query) : query);
  const reads = [
    messages ? qc.prefetchQuery(as(messagesQuery(api, orgId, channelId))) : undefined,
    qc.prefetchQuery(as(channelMembersQuery(api, orgId, channelId))),
    qc.prefetchQuery(as(channelThreadsQuery(api, orgId, channelId, "all"))),
    qc.prefetchQuery(as(channelThreadsQuery(api, orgId, channelId, "archived"))),
    qc.prefetchQuery(as(consultationsQuery(api, orgId, channelId))),
    qc.prefetchQuery(as(followUpsQuery(api, orgId, channelId))),
  ];
  if (api.pins) reads.push(qc.prefetchQuery(as(pinsQuery(api, orgId, channelId))));
  // The rows ask for it once they show: here it goes with the rest in one request.
  reads.push(qc.prefetchQuery(as(talkAsksQuery(api, orgId, channelId))));
  const filesFilter = recentFilesFilters(channelId);
  reads.push(
    qc.prefetchInfiniteQuery(
      as({
        queryKey: keys.artifactList(orgId, filesFilter),
        queryFn: ({ pageParam }: { pageParam: string }) =>
          api.artifacts.page(orgId, filesFilter, pageParam || undefined),
        initialPageParam: "",
      }),
    ),
  );
  return Promise.all(reads);
}

/**
 * A channel's reads, only for a channel I'm in (the server refuses the rest until I join). With the channel list
 * cached (the sidebar's) that is known at once; without it (a cold open of a channel's address) the messages are asked
 * for and the list right after them, rather than one waiting for the other: a refused read of a channel I'm not in is
 * harmless (its page doesn't read the messages until I join).
 */
export function prefetchChannel(
  qc: QueryClient,
  api: ApiClient,
  orgId: string,
  channelId: string,
  early = false,
): Promise<unknown> | null {
  preloadConversationChunk("channel");
  const channels = qc.getQueryData<Channel[]>(keys.channels(orgId));
  if (channels) {
    if (!isBooting(orgId)) void qc.prefetchQuery(channelsQuery(api, orgId));
    return channels.some((c) => c.id === channelId && c.isMember)
      ? prefetchConversation(qc, api, orgId, channelId, early)
      : null;
  }
  // The workspace's first read (`prefetchShell`) brings the list: asked beside it, it would be read twice.
  if (!isBooting(orgId)) void qc.prefetchQuery(channelsQuery(api, orgId));
  return prefetchConversation(qc, api, orgId, channelId, early);
}

/** The DM page's own query (`DmPage`): which conversation a DM with this agent or person is. */
export const dmKey = (orgId: string, kind: "agent" | "person", id: string) => ["org", orgId, "dm", kind, id] as const;

/**
 * A DM already in my list needs no `POST /dms` (which opens one) to know its conversation: the page's query gets it
 * from the list, and its messages (plus an agent DM's right sidebar reads) are read now. A DM not in the list is
 * opened by its page, as before; a hover never opens one.
 */
export function prefetchDm(
  qc: QueryClient,
  api: ApiClient,
  orgId: string,
  kind: "agent" | "person",
  id: string,
  early = false,
): Promise<unknown> | null {
  preloadConversationChunk("dm");
  if (kind === "agent") {
    void qc.prefetchQuery(agentDetailQuery(api, orgId, id));
    void qc.prefetchQuery(routinesQuery(api, orgId));
    void qc.prefetchQuery(usageQuery(api, orgId));
    if (api.desktop?.status) {
      void qc.prefetchQuery({
        queryKey: keys.agentDesktop(orgId, id),
        queryFn: () => api.desktop.status(orgId, id, undefined, true),
        retry: false,
      });
    }
  }
  const known = qc
    .getQueryData<DirectMessage[]>(keys.dms(orgId))
    ?.find((d) => d.with.type === kind && d.with.id === id);
  if (!known) {
    if (!isBooting(orgId)) void qc.prefetchQuery(dmsQuery(api, orgId));
    return null;
  }
  const key = dmKey(orgId, kind, id);
  if (qc.getQueryData(key) === undefined) qc.setQueryData(key, { channelId: known.channelId });
  return prefetchConversation(qc, api, orgId, known.channelId, early);
}

const dmOfPlace = (qc: QueryClient, { orgId, kind, id }: ConversationPlace) =>
  qc
    .getQueryData<DirectMessage[]>(keys.dms(orgId))
    ?.find((d) => d.with.type === (kind === "dm-agent" ? "agent" : "person") && d.with.id === id);
const channelRowOf = (qc: QueryClient, { orgId, id }: ConversationPlace) =>
  qc.getQueryData<Channel[]>(keys.channels(orgId))?.find((c) => c.id === id);

/** The conversation behind a place of the lists: undefined for one they don't have (a DM never opened). */
const channelOfPlace = (qc: QueryClient, place: ConversationPlace): string | undefined =>
  place.kind === "channel" ? channelRowOf(qc, place)?.id : dmOfPlace(qc, place)?.channelId;

/**
 * What a conversation opens with, before its opening: null, with nothing asked, when all of it is kept and holds the
 * newest message its list row names (its page reads what changed as it shows). A place the lists don't have is left to
 * its press.
 */
export function prefetchPlace(
  qc: QueryClient,
  api: ApiClient,
  place: ConversationPlace,
  early: boolean,
): Promise<unknown> | null {
  const { orgId, kind, id } = place;
  const other = kind === "dm-agent" ? "agent" : "person";
  const channelId = channelOfPlace(qc, place);
  // Not in my lists: opening it may make it, which only its page does.
  if (!channelId && early) return null;
  if (channelId) {
    hydrateSavedChat(orgId, channelId);
    const last = (kind === "channel" ? channelRowOf(qc, place) : dmOfPlace(qc, place))?.lastMessage?.id ?? null;
    if (conversationKept(qc, orgId, channelId, last)) {
      preloadConversationChunk(kind === "channel" ? "channel" : "dm");
      const key = dmKey(orgId, other, id);
      if (kind !== "channel" && qc.getQueryData(key) === undefined) qc.setQueryData(key, { channelId });
      if (conversationKept(qc, orgId, channelId, last, true)) return null;
      return prefetchConversation(qc, api, orgId, channelId, early, { messages: false });
    }
  }
  if (kind === "channel") return prefetchChannel(qc, api, orgId, id, early);
  return prefetchDm(qc, api, orgId, other, id, early);
}

/**
 * The thread a link names, when it opens in its conversation (`opensInConversation`) and that conversation is in my
 * lists (an archived channel's isn't: its page would say it isn't there): read once unless held already (awaited:
 * where it lives decides the page). Null: its own page, which also says when a thread is gone.
 */
export async function threadInConversation(
  qc: QueryClient,
  api: ApiClient,
  orgId: string,
  threadId: string,
): Promise<ThreadInfo | null> {
  const [thread, channels, dms] = await Promise.all([
    qc
      .ensureQueryData({
        queryKey: keys.threadInfo(orgId, threadId),
        queryFn: () => api.threads.get(orgId, threadId),
        staleTime: 15_000,
      })
      .then((found) => {
        // Where it opens is known: its messages needn't wait for the lists.
        if (opensInConversation(found)) prefetchConversation(qc, api, orgId, found.channelId);
        return found;
      })
      .catch(() => null),
    qc.ensureQueryData(channelsQuery(api, orgId)).catch((): Channel[] => []),
    qc.ensureQueryData(dmsQuery(api, orgId)).catch((): DirectMessage[] => []),
  ]);
  if (!thread || !opensInConversation(thread)) return null;
  const listed = channels.some((c) => c.id === thread.channelId) || dms.some((d) => d.channelId === thread.channelId);
  return listed ? thread : null;
}
