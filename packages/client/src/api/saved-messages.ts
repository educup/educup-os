import { type QueryClient, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "./context";
import { keys } from "./keys";
import type { KeptMessage, SavedMessage } from "./types";

/** What I do with a message for myself (ADR 0332): only what is given changes; `remindAt: null` takes a reminder back. */
export interface KeepChange {
  messageId: string;
  saved?: boolean;
  remindAt?: string | null;
}

const stateKey = (orgId: string) => [...keys.savedMessages(orgId), "state"] as const;
const listKey = (orgId: string) => [...keys.savedMessages(orgId), "list"] as const;
type State = { items: KeptMessage[] };
type Pages = { pages: { items: SavedMessage[]; nextCursor: string | null }[]; pageParams: unknown[] };

const isKept = (k: KeptMessage) => k.saved || k.remindAt !== null;

/** Whether I saved this message and when I am reminded of it. One read holds them all, asked for with the first. */
export function useKeptMessage(orgId: string, messageId: string): KeptMessage | undefined {
  const api = useApi();
  return useQuery({
    queryKey: stateKey(orgId),
    queryFn: async (): Promise<State> => (await api.savedMessages?.state(orgId)) ?? { items: [] },
    enabled: Boolean(api.savedMessages),
    staleTime: 5 * 60_000,
    select: (state) => state.items.find((k) => k.messageId === messageId),
  }).data;
}

/** "Tracked" follows notifications, which a message isn't: Saved takes every other source of the inbox's filter. */
export const savedScope = (scope: string) => (scope === "tracked" ? "" : scope);

/** "Saved": the messages I keep, the last kept first; `scope`, only those from one source (`savedScope`). */
export function useSavedMessages(orgId: string, enabled = true, scope = "") {
  const api = useApi();
  const list = useInfiniteQuery({
    queryKey: [...listKey(orgId), scope],
    queryFn: async ({ pageParam }) =>
      (await api.savedMessages?.list(orgId, pageParam, scope || undefined)) ?? { items: [], nextCursor: null },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled,
  });
  return { ...list, items: list.data?.pages.flatMap((p) => p.items) };
}

/** `change` over what the lists hold: a message no longer kept leaves "Saved" at once. */
function put(qc: QueryClient, orgId: string, change: KeepChange) {
  const over = <K extends KeptMessage>(k: K): K => ({
    ...k,
    ...(change.saved === undefined ? {} : { saved: change.saved }),
    ...(change.remindAt === undefined ? {} : { remindAt: change.remindAt }),
  });
  qc.setQueryData<State>(stateKey(orgId), (state) => {
    if (!state) return state;
    const had = state.items.find((k) => k.messageId === change.messageId);
    const now = over(had ?? { messageId: change.messageId, saved: false, remindAt: null });
    const rest = state.items.filter((k) => k !== had);
    return { items: isKept(now) ? [now, ...rest] : rest };
  });
  qc.setQueriesData<Pages>(
    { queryKey: listKey(orgId) },
    (list) =>
      list && {
        ...list,
        pages: list.pages.map((p) => ({
          ...p,
          items: p.items.map((k) => (k.messageId === change.messageId ? over(k) : k)).filter(isKept),
        })),
      },
  );
}

/** Saves a message or lets it go, and sets or takes back its reminder: said at once, put back if the server refuses. */
export function useKeepMessage(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const queryKey = keys.savedMessages(orgId);
  const mutationKey = ["keep-message", orgId];
  return useMutation({
    mutationKey,
    // One at a time, so the last press is the last the server hears.
    scope: { id: `keep-message:${orgId}` },
    meta: { silent: true },
    mutationFn: async ({ messageId, ...change }: KeepChange) => {
      if (!api.savedMessages) throw new Error("saved messages aren't served here");
      return api.savedMessages.keep(orgId, messageId, change);
    },
    onMutate: async (change) => {
      await qc.cancelQueries({ queryKey });
      const before = qc.getQueriesData({ queryKey });
      put(qc, orgId, change);
      return { before };
    },
    onError: (_error, _change, context) => {
      for (const [key, data] of context?.before ?? []) qc.setQueryData(key, data);
    },
    onSettled: () => {
      if (qc.isMutating({ mutationKey }) <= 1) void qc.invalidateQueries({ queryKey });
    },
  });
}

/** Something I keep changed on another device, or its reminder came. */
export function applySavedMessagesEvent(qc: QueryClient, orgId: string, event: { type: string }) {
  if (event.type !== "saved_messages.changed" || qc.isMutating({ mutationKey: ["keep-message", orgId] })) return;
  void qc.invalidateQueries({ queryKey: keys.savedMessages(orgId) });
}
