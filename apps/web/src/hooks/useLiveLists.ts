import { type Channel, channelsQuery, type DirectMessage, dmsQuery, keys, useApi } from "@agenteschat/client";
import { dmHoldsMessages } from "@agenteschat/client/lib/audience";
import { pickedFrom } from "@agenteschat/client/lib/picked-from";
import { type DmListed, dmList } from "@agenteschat/client/lib/recent";
import { hashKey, type QueryClient, type QueryKey, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useSyncExternalStore } from "react";

/*
 * The conversations as the sidebar lays them out, apart from what every message moves (the last one, how many are
 * unread): the lists here stay the same until a conversation comes, goes or changes hands, and the rest is each row's
 * own (`useLiveRow`), each count's (`useOfLive`) and the order's (`useDmOrder`).
 */

const laidOut = pickedFrom(
  (c: Channel) => ({
    ...c,
    unreadCount: undefined,
    mentionCount: undefined,
    lastMessage: undefined,
    lastReadAt: undefined,
  }),
  (channels) => channels,
);

/** The channels for the sidebar's own drawing. `whole`: with their counts too, for a list that depends on them. */
export function useChannelLayout(orgId: string, whole: boolean) {
  return useQuery({ ...channelsQuery(useApi(), orgId), select: whole ? undefined : laidOut });
}

/** Which direct conversations there are, whose, and whether each holds anything. */
const talks = pickedFrom(
  (d: DirectMessage) => ({ channelId: d.channelId, withId: d.with.id, holds: dmHoldsMessages(d) }),
  (dms) => dms,
);

export function useDmLayout(orgId: string) {
  return useQuery({ ...dmsQuery(useApi(), orgId), select: talks });
}

type Listener = () => void;

/** A cached list by id, with one subscription to it for every row: a change tells its own row. */
function createLive<T>(qc: QueryClient, queryKey: QueryKey, idOf: (item: T) => string) {
  const hash = hashKey(queryKey);
  const none: T[] = [];
  let list: T[] | undefined;
  let byId: ReadonlyMap<string, T> = new Map();
  const read = () => {
    const now = qc.getQueryData<T[]>(queryKey);
    if (now !== list) {
      list = now;
      byId = new Map((now ?? none).map((item) => [idOf(item), item]));
    }
    return byId;
  };
  const rows = new Map<string, Set<Listener>>();
  const any = new Set<Listener>();
  let told = byId;
  let stop: Listener | null = null;
  const hear = () => {
    const now = read();
    if (now === told) return;
    const before = told;
    told = now;
    for (const [id, listeners] of rows) if (before.get(id) !== now.get(id)) for (const l of listeners) l();
    for (const l of any) l();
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
      if (rows.size > 0 || any.size > 0) return;
      stop?.();
      stop = null;
    };
  };
  return {
    get: (id: string) => read().get(id),
    list: () => {
      read();
      return list ?? none;
    },
    row(id: string, listener: Listener) {
      const listeners = rows.get(id) ?? new Set<Listener>();
      rows.set(id, listeners);
      return listen(listeners, listener, () => rows.get(id) === listeners && rows.delete(id));
    },
    any: (listener: Listener) => listen(any, listener),
  };
}

export type Live<T> = ReturnType<typeof createLive<T>>;
export type LiveChannels = Live<Channel>;
/** By whom the conversation is with. */
export type LiveDms = Live<DirectMessage>;

export function useLiveLists(orgId: string): { channels: LiveChannels; dms: LiveDms } {
  const qc = useQueryClient();
  return useMemo(
    () => ({
      channels: createLive<Channel>(qc, keys.channels(orgId), (c) => c.id),
      dms: createLive<DirectMessage>(qc, keys.dms(orgId), (d) => d.with.id),
    }),
    [qc, orgId],
  );
}

/** A row's own conversation as it is now, drawn again when that one alone changes. */
export function useLiveRow<T>(live: Live<T>, id: string): T | undefined {
  const subscribe = useCallback((listener: Listener) => live.row(id, listener), [live, id]);
  return useSyncExternalStore(subscribe, () => live.get(id));
}

/** A primitive value derived from selected rows, drawn again when it changes. */
export function useOfLive<T, V extends number | boolean | string>(
  live: Live<T>,
  ids: readonly string[],
  of: (items: T[]) => V,
): V {
  return useSyncExternalStore(live.any, () => of(ids.flatMap((id) => live.get(id) ?? [])));
}

/** Who Mensagens diretas lists, in its order (`dmList`): drawn again when someone's place changes, not at a message. */
export function useDmOrder<L extends DmListed>(
  live: LiveDms,
  listed: readonly L[],
  { show, first, locale }: { show: "all" | "recent"; first?: string | undefined; locale: string },
): L[] {
  const order = useSyncExternalStore(live.any, () =>
    dmList(listed, live.list(), { show, ...(first ? { first } : {}), locale })
      .map((l) => l.id)
      .join("\n"),
  );
  const byId = new Map(listed.map((l) => [l.id, l]));
  return order.split("\n").flatMap((id) => byId.get(id) ?? []);
}
