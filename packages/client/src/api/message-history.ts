import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { githubCommentOf } from "../lib/github-comment";
import type { ApiClient } from "./client";
import { useApi } from "./context";
import { keys } from "./keys";
import type { Ack, Edit } from "./message-history-api";
import { cacheMessage } from "./queries";
import type { Message } from "./types";

/** How long the receipts of a conversation wait for more after a read of them (`reloadReceipts`). */
export const RECEIPTS_BURST_MS = 2000;
/** The conversations whose receipts were read less than that ago, per query client; true: more came since. */
const receiptBursts = new WeakMap<QueryClient, Map<string, boolean>>();

/**
 * A message's receipts changed, or its words did (`edit`): the conversation's lists read again. Every reader's device
 * says it got a message and then that it was read, and each says so to everyone there: the first is read at once, the
 * ones within `RECEIPTS_BURST_MS` together at its end, or a message to twenty people reads the page forty times.
 */
export function reloadReceipts(qc: QueryClient, orgId: string, channelId: string, edit: boolean) {
  if (!edit) {
    const bursts = receiptBursts.get(qc) ?? new Map<string, boolean>();
    receiptBursts.set(qc, bursts);
    const key = `${orgId}:${channelId}`;
    if (bursts.has(key)) return void bursts.set(key, true);
    bursts.set(key, false);
    setTimeout(() => {
      const more = bursts.get(key);
      bursts.delete(key);
      if (more) reloadReceipts(qc, orgId, channelId, false);
    }, RECEIPTS_BURST_MS);
  }
  void qc.invalidateQueries({ queryKey: ["org", orgId, "message-history", channelId] });
  void qc.invalidateQueries({
    queryKey: ["org", orgId, "channel", channelId],
    predicate: (q) => edit || q.queryKey[4] === "messages" || q.queryKey[4] === "thread" || q.queryKey[4] === "forum",
  });
  if (edit) {
    void qc.invalidateQueries({ queryKey: keys.threads(orgId) });
    void qc.invalidateQueries({ queryKey: keys.olderPages(orgId, channelId) });
    void qc.invalidateQueries({ queryKey: keys.channels(orgId) });
  }
}

export function useMessageHistory(orgId: string, m: Message, enabled = true) {
  const api = useApi();
  const qc = useQueryClient();
  const history = useQuery({
    queryKey: ["org", orgId, "message-history", m.channelId, m.id],
    queryFn: () => api.messageHistory.get(orgId, m.id),
    enabled,
    gcTime: 0,
    retry: false,
  });
  const edit = useMutation({
    mutationFn: (input: Omit<Edit, "version">) =>
      api.messageHistory.edit(orgId, m.id, { ...input, version: m.editedAt ?? m.createdAt }),
    onSuccess: (updated) => {
      cacheMessage(qc, orgId, updated);
      reloadReceipts(qc, orgId, m.channelId, true);
    },
  });
  return { history, edit };
}

export function useReceiptPreference(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const queryKey = ["org", orgId, "receipt-preference"];
  const preference = useQuery({ queryKey, queryFn: () => api.messageHistory.preference(orgId) });
  const change = useMutation({
    mutationFn: (value: boolean) => api.messageHistory.preference(orgId, value),
    onSuccess: (data) => {
      qc.setQueryData(queryKey, data);
      void qc.invalidateQueries({ queryKey: ["org", orgId, "channel"] });
    },
  });
  return { preference, change };
}

export function messageEditFiles(m: Message): { id: string; title: string }[] {
  return Array.isArray(m.meta?.artifacts) ? m.meta.artifacts.filter((f) => typeof f?.id === "string") : [];
}
export function mayReviseMessage(m: Message, meId: string | null) {
  return (
    !!meId &&
    m.author.type === "person" &&
    m.author.id === meId &&
    !m.deletedAt &&
    !m.local &&
    !m.meta?.voice &&
    !m.meta?.app &&
    githubCommentOf(m.meta)?.way !== "in" &&
    !m.meta?.integration
  );
}

const perApi = new WeakMap<ApiClient, Map<string, { queued: Map<string, Ack>; sent: Map<string, boolean> }>>();
export function queueMessageAck(api: ApiClient, orgId: string, meId: string | null, m: Message, read: boolean) {
  if (!meId || m.author.id === meId || m.local || m.deletedAt || !api.messageHistory) return;
  const queues = perApi.get(api) ?? new Map<string, { queued: Map<string, Ack>; sent: Map<string, boolean> }>();
  perApi.set(api, queues);
  const channelKey = JSON.stringify([orgId, meId, m.channelId]);
  const batch = queues.get(channelKey) ?? { queued: new Map<string, Ack>(), sent: new Map<string, boolean>() };
  queues.set(channelKey, batch);
  const version = m.editedAt ?? m.createdAt;
  const key = m.id + version;
  if (batch.sent.get(key) || batch.queued.get(key)?.read || (!read && (batch.sent.has(key) || batch.queued.has(key))))
    return;
  const schedule = batch.queued.size === 0;
  batch.queued.set(key, { id: m.id, version, read });
  if (schedule)
    setTimeout(() => {
      const entries = [...batch.queued.entries()];
      batch.queued.clear();
      for (let i = 0; i < entries.length; i += 100) {
        const part = entries.slice(i, i + 100);
        for (const [id, a] of part) batch.sent.set(id, a.read);
        void api.messageHistory
          .acknowledge(
            orgId,
            m.channelId,
            part.map(([, ack]) => ack),
            meId,
          )
          .catch(() => {
            for (const [id, a] of part) if (batch.sent.get(id) === a.read) batch.sent.delete(id);
          });
      }
      if (batch.sent.size > 1000) for (const old of [...batch.sent.keys()].slice(0, -500)) batch.sent.delete(old);
    }, 180);
}

type ReceiptReader = Awaited<ReturnType<ApiClient["messageHistory"]["get"]>>["versions"][number]["readers"][number];

/** Each recipient belongs to exactly one group for this version. Keep the server's order within groups. */
export function receiptGroups(readers: readonly ReceiptReader[], version: string, locale: string) {
  const day = new Date(version).toDateString();
  const groups = (["read", "delivered", "pending"] as const).map((status) => ({
    status,
    rows: [] as { userId: string; name: string; at: string | null; time?: string }[],
  }));
  for (const reader of readers) {
    const at = reader.readAt ?? reader.deliveredAt;
    const date = at ? new Date(at) : null;
    const group = reader.readAt ? groups[0] : reader.deliveredAt ? groups[1] : groups[2];
    group?.rows.push({
      userId: reader.userId,
      name: reader.name,
      at,
      time: date?.toDateString() === day ? date.toLocaleTimeString(locale) : date?.toLocaleString(locale),
    });
  }
  return groups.filter((group) => group.rows.length);
}
