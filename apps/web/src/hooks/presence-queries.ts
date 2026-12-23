import { agentStatusQuery, aiStatusQuery, type Person, peopleQuery, useApi } from "@agenteschat/client";
import { QueryObserver, useQueryClient } from "@tanstack/react-query";
import { useMemo, useSyncExternalStore } from "react";

/** The longest a timer waits. */
const LONGEST_WAIT = 2 ** 31 - 1;
/** Milliseconds until the next line's end; a while for one already past, whose clock the server is behind. */
function nextEnd(people: readonly Person[] | undefined): number | false {
  const ends = (people ?? []).flatMap((p) => (p.status?.until ? [Date.parse(p.status.until)] : []));
  if (ends.length === 0) return false;
  const wait = Math.min(...ends) - Date.now();
  return wait > 0 ? Math.min(wait + 1000, LONGEST_WAIT) : 15_000;
}

/**
 * One observer per workspace list. The first visible reader subscribes to the query, the last one releases it.
 * Index the response once so each avatar and author line can read just its own record, including on live updates.
 * Only the sidebar polls agent statuses.
 */
export function usePresenceQueries(orgId: string) {
  const api = useApi();
  const client = useQueryClient();
  return useMemo(
    () => ({
      people: new QueryObserver(client, {
        ...peopleQuery(api, orgId),
        // A line's end tells nobody: the list is read again then, without it.
        refetchInterval: ({ state }) => nextEnd(state.data),
        select: (rows) => new Map(rows.map((person) => [person.userId, person])),
      }),
      agents: new QueryObserver(client, {
        ...agentStatusQuery(api, orgId),
        refetchInterval: false,
        select: (rows) => new Map(rows.map((agent) => [agent.agentId, agent])),
      }),
      ai: new QueryObserver(client, {
        ...aiStatusQuery(api, orgId),
        select: (status) => new Map(status.agents.map((a) => [a.agentId, a.state])),
      }),
    }),
    [client, api, orgId],
  );
}

const skip = () => () => {};

/** Undefined while the list loads, null when the workspace doesn't include this actor. */
export function usePresenceEntry<T>(
  query: {
    subscribe(listener: () => void): () => void;
    getCurrentResult(): { data: ReadonlyMap<string, T> | undefined };
  },
  id: string | null | undefined,
) {
  return useSyncExternalStore(id ? query.subscribe : skip, () => {
    const index = query.getCurrentResult().data;
    return id && index ? (index.get(id) ?? null) : undefined;
  });
}
