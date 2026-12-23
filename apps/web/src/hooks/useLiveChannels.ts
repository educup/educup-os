import { type Channel, channelsQuery, keys, useApi } from "@agenteschat/client";
import { hashKey, type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useSyncExternalStore } from "react";

/**
 * The channels as the sidebar lays them out, without what every message moves (the last one, how many are unread):
 * the same list until a channel comes, goes, is renamed or changes hands. The rest is each row's own (`useLiveChannel`).
 */
const laidOut = (list: Channel[]) =>
  list.map((c) => ({
    ...c,
    unreadCount: undefined,
    mentionCount: undefined,
    lastMessage: undefined,
    lastReadAt: undefined,
  }));

/** The channels for the sidebar's own drawing. `whole`: with their counts too, for a list that depends on them. */
export function useChannelLayout(orgId: string, whole: boolean) {
  return useQuery({ ...channelsQuery(useApi(), orgId), select: whole ? undefined : laidOut });
}

type Listener = () => void;

/** The cached channels by id, with one subscription to them for every row: a message tells its own channel's row. */
function createLiveChannels(qc: QueryClient, orgId: string) {
  const queryKey = keys.channels(orgId);
  const hash = hashKey(queryKey);
  let list: Channel[] | undefined;
  let byId: ReadonlyMap<string, Channel> = new Map();
  const read = () => {
    const now = qc.getQueryData<Channel[]>(queryKey);
    if (now !== list) {
      list = now;
      byId = new Map((now ?? []).map((c) => [c.id, c]));
    }
    return byId;
  };
  const rows = new Map<string, Set<Listener>>();
  const all = new Set<Listener>();
  let told = byId;
  let stop: Listener | null = null;
  const hear = () => {
    const now = read();
    if (now === told) return;
    const before = told;
    told = now;
    for (const [id, listeners] of rows) if (before.get(id) !== now.get(id)) for (const l of listeners) l();
    for (const l of all) l();
  };
  const listen = (to: Set<Listener>, listener: Listener, empty?: () => void) => {
    if (!stop) {
      told = read();
      stop = qc.getQueryCache().subscribe((e) => {
        if (e.type === "updated" && e.query.queryHash === hash) hear();
      });
    }
    to.add(listener);
    return () => {
      to.delete(listener);
      if (to.size === 0) empty?.();
      if (rows.size > 0 || all.size > 0) return;
      stop?.();
      stop = null;
    };
  };
  return {
    get: (id: string) => read().get(id),
    row(id: string, listener: Listener) {
      const listeners = rows.get(id) ?? new Set<Listener>();
      rows.set(id, listeners);
      return listen(listeners, listener, () => rows.get(id) === listeners && rows.delete(id));
    },
    any: (listener: Listener) => listen(all, listener),
  };
}

export type LiveChannels = ReturnType<typeof createLiveChannels>;

export function useLiveChannels(orgId: string): LiveChannels {
  const qc = useQueryClient();
  return useMemo(() => createLiveChannels(qc, orgId), [qc, orgId]);
}

/** A row's channel as it is now, drawn again when that channel alone changes. */
export function useLiveChannel(live: LiveChannels, channel: Channel): Channel {
  const { id } = channel;
  const subscribe = useCallback((listener: Listener) => live.row(id, listener), [live, id]);
  return useSyncExternalStore(subscribe, () => live.get(id)) ?? channel;
}

/** A number (or a yes or no) of some of the channels, drawn again when it changes. */
export function useOfChannels<T extends number | boolean>(
  live: LiveChannels,
  ids: readonly string[],
  of: (channels: Channel[]) => T,
): T {
  return useSyncExternalStore(live.any, () => of(ids.flatMap((id) => live.get(id) ?? [])));
}
