import { BoundedMap } from "@agenteschat/ui/bounded-map";
import {
  mutationOptions,
  type Query,
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useRef } from "react";
import { answerWithin, errorCode, sendWaits } from "../lib/errors";
import { githubCommentOf } from "../lib/github-comment";
import { pacer } from "../lib/pace";
import type { ApiClient } from "./client";
import { useApi } from "./context";
import { keys } from "./keys";
import type { Ack, Edit } from "./message-history-api";
import { SEND_ANSWER_MS } from "./queries";
import { applyRevised, baseVersion, beginRevision, settleRevision, withRevisions } from "./revisions";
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
  const edit = useMutation(reviseMutation(api, qc, orgId, m));
  return { history, edit };
}

/** The conversation's messages and its threads', and nothing else of it. */
const readMessagesAgain = (qc: QueryClient, orgId: string, channelId: string) =>
  void qc.invalidateQueries({
    queryKey: ["org", orgId, "channel", channelId],
    predicate: (q) => q.queryKey[4] === "messages" || q.queryKey[4] === "thread",
  });

/** An edit as its editor gives it. `files`: what it holds, by name, for the editor to open again on them. */
export type Revise = Omit<Edit, "version"> & { files?: { id: string; title: string }[] };

/** Edits the server refused, or never answered, by message: their editor opens again on what was written, and why. */
const refused = new BoundedMap<string, { input: Revise; error: unknown }>(50);
export const refusedRevision = (messageId: string) => refused.get(messageId);
export const forgetRefusedRevision = (messageId: string) => void refused.delete(messageId);

/**
 * An edit shows at once in every copy of the message here, as a message sent does, and is the server's from its answer
 * on. Refused, or with no answer, the words from before come back and what was written is kept (`refusedRevision`):
 * never lost, and never shown as saved. Several edits of one message go one after the other, each against the version
 * the one before it made.
 */
export function reviseMutation(api: ApiClient, qc: QueryClient, orgId: string, m: Message, onRefused?: () => void) {
  return mutationOptions({
    scope: { id: `revise:${m.id}` },
    // Offline it fails at once, with what was written still in hand, and not whenever the connection is back.
    networkMode: "always",
    mutationFn: ({ files: _, ...input }: Revise) =>
      answerWithin(
        api.messageHistory.edit(orgId, m.id, { ...input, version: baseVersion(qc, orgId, m) }),
        SEND_ANSWER_MS,
      ),
    onMutate: (input) => {
      refused.delete(m.id);
      return { token: beginRevision(qc, orgId, m, input) };
    },
    onSuccess: (updated: Message, _input: Revise, { token }) => settleRevision(qc, orgId, m, token, updated),
    onError: (error, input, context) => {
      if (context) settleRevision(qc, orgId, m, context.token);
      refused.set(m.id, { input, error });
      // Written all the same, maybe, or edited elsewhere: what the server has now is read.
      if (sendWaits(error) || errorCode(error) === "version_conflict") readMessagesAgain(qc, orgId, m.channelId);
      onRefused?.();
    },
  });
}

/**
 * An edit of this message by an editor that closes with it. `onRefused`: with the message as it is now, for the editor
 * to open again on what was written (`refusedRevision`).
 */
export function useRevise(orgId: string, m: Message, onRefused: (message: Message) => void) {
  const api = useApi();
  const qc = useQueryClient();
  const heard = useRef(onRefused);
  heard.current = onRefused;
  return (input: Revise) => {
    const options = reviseMutation(api, qc, orgId, m, () => heard.current(withRevisions(qc, orgId, [m])[0] ?? m));
    void qc
      .getMutationCache()
      .build(qc, options)
      .execute(input)
      .catch(() => {});
  };
}

/** `message.revised`: the message it brings goes into its copies here; from an older server the conversation reads. */
export function reviseMessages(
  qc: QueryClient,
  orgId: string,
  event: Extract<ChannelEvent, { type: "message.revised" }>,
) {
  if (!applyRevised(qc, orgId, event)) return reloadReceipts(qc, orgId, event.channelId, true);
  if (event.more) readMessagesAgain(qc, orgId, event.channelId);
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
    (!m.meta?.forwarded || !!m.body.trim()) &&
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
