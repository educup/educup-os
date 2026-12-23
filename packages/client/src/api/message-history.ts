import { type Query, type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { githubCommentOf } from "../lib/github-comment";
import { pacer } from "../lib/pace";
import type { ApiClient } from "./client";
import { useApi } from "./context";
import { keys } from "./keys";
import type { Ack, Edit } from "./message-history-api";
import { cacheMessage } from "./queries";
import type { ChannelEvent, Message } from "./types";

/** How far apart the reads of a burst of receipts are: one at its start, one at its end. */
const RECEIPTS_GAP_MS = 500;
const receiptPacers = new WeakMap<QueryClient, ReturnType<typeof pacer>>();

/**
 * Who read what changed in a conversation, or (`edit`) a message's words did. The first says nothing else, and every
 * reader of a message sends one (this app's own among them): a burst of them reads the messages once at its start and
 * once at its end. An edit reads at once, each time.
 */
export function reloadReceipts(qc: QueryClient, orgId: string, channelId: string, edit: boolean) {
  if (edit) return readReceipts(qc, orgId, channelId, true);
  const pace = receiptPacers.get(qc) ?? pacer(RECEIPTS_GAP_MS);
  receiptPacers.set(qc, pace);
  pace(`${orgId}:${channelId}`, () => readReceipts(qc, orgId, channelId, false));
}

/**
 * `message.receipts`: the counts it brings into the messages the conversation's lists hold, with nothing read again but
 * a message's open "who read it". From an older server, which brings none, the conversation reads (`reloadReceipts`).
 */
export function applyReceipts(
  qc: QueryClient,
  orgId: string,
  event: Extract<ChannelEvent, { type: "message.receipts" }>,
) {
  const { channelId, receipts } = event;
  if (!receipts) return reloadReceipts(qc, orgId, channelId, false);
  if (receipts.length === 0) return;
  const pace = receiptPacers.get(qc) ?? pacer(RECEIPTS_GAP_MS);
  receiptPacers.set(qc, pace);
  pace(`${orgId}:${channelId}:history`, () =>
    qc.invalidateQueries({ queryKey: ["org", orgId, "message-history", channelId] }),
  );
  const lists = {
    queryKey: ["org", orgId, "channel", channelId],
    predicate: (q: Query) => q.queryKey[4] === "messages" || q.queryKey[4] === "thread",
  };
  const byId = new Map(receipts.map((r) => [r.id, r]));
  const put = () => {
    for (const query of qc.getQueryCache().findAll(lists)) {
      const list = query.state.data as Message[] | undefined;
      if (!Array.isArray(list)) continue;
      let changed = false;
      const next = list.map((m) => {
        const r = m && byId.get(m.id);
        // Of other words (an edit on its way), or behind what a later read brought.
        if (!r || r.version !== (m.editedAt ?? m.createdAt) || (m.delivery?.readCount ?? 0) > r.delivery.readCount)
          return m;
        const { readCount, readAt, deliveredAt } = m.delivery ?? {};
        const { delivery } = r;
        if (readCount === delivery.readCount && readAt === delivery.readAt && deliveredAt === delivery.deliveredAt)
          return m;
        changed = true;
        return { ...m, delivery };
      });
      // The list stays as old, and as marked, as it was: only this changed.
      if (changed) query.setState({ data: next });
    }
  };
  put();
  // A read on its way may have left before these: they go in again once it lands.
  if (qc.isFetching(lists) > 0)
    void qc.refetchQueries({ ...lists, fetchStatus: "fetching" }, { cancelRefetch: false }).then(put);
}

function readReceipts(qc: QueryClient, orgId: string, channelId: string, edit: boolean) {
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

/** How long what was read waits for more of it before it is said. */
const READ_WAIT_MS = 180;
/**
 * How long a message that only got here waits to be said with it: one on screen counts as read after 800 ms there, and
 * then both go as one. A conversation opened, or a message that arrives in an open one, said each on its own.
 */
const DELIVERED_WAIT_MS = 1200;

interface AckBatch {
  queued: Map<string, Ack>;
  sent: Map<string, boolean>;
  leaving: { timer: ReturnType<typeof setTimeout>; at: number } | null;
}
const perApi = new WeakMap<ApiClient, Map<string, AckBatch>>();
export function queueMessageAck(api: ApiClient, orgId: string, meId: string | null, m: Message, read: boolean) {
  if (!meId || m.author.id === meId || m.local || m.deletedAt || !api.messageHistory) return;
  const queues = perApi.get(api) ?? new Map<string, AckBatch>();
  perApi.set(api, queues);
  const channelKey = JSON.stringify([orgId, meId, m.channelId]);
  const batch: AckBatch = queues.get(channelKey) ?? { queued: new Map(), sent: new Map(), leaving: null };
  queues.set(channelKey, batch);
  const version = m.editedAt ?? m.createdAt;
  const key = m.id + version;
  if (batch.sent.get(key) || batch.queued.get(key)?.read || (!read && (batch.sent.has(key) || batch.queued.has(key))))
    return;
  batch.queued.set(key, { id: m.id, version, read });
  const wait = read ? READ_WAIT_MS : DELIVERED_WAIT_MS;
  const at = Date.now() + wait;
  if (batch.leaving && batch.leaving.at <= at) return;
  clearTimeout(batch.leaving?.timer);
  const send = () => {
    batch.leaving = null;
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
  };
  batch.leaving = { timer: setTimeout(send, wait), at };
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
