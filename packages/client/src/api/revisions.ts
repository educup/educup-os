import { BoundedMap } from "@agenteschat/ui/bounded-map";
import type { Query, QueryClient } from "@tanstack/react-query";
import { quoteExcerpt } from "../lib/reply";
import { listedText } from "../lib/voice";
import { keys } from "./keys";
import type { Channel, ChannelEvent, DirectMessage, Message, MessagePin, ThreadInfo } from "./types";

/** What an edit changes of a message. The rest of a copy held here (its reactions, its thread's line) stays. */
type Words = Pick<Message, "body" | "meta" | "editedAt" | "mentionedAgentIds" | "mentionedUserIds">;

interface Revision {
  /** The words the server has, as far as this app knows. */
  saved: Words;
  /** My edits on their way, oldest first: the last one is what shows. */
  mine: { token: object; words: Words }[];
  excerpt?: string;
}

/** How many edited messages a client remembers, for the pages it reads later that may be older than the edit. */
const KEPT = 200;
const store = new WeakMap<QueryClient, Map<string, Revision>>();
const listeners = new WeakMap<QueryClient, Set<() => void>>();

function revisionsOf(qc: QueryClient) {
  const kept = store.get(qc) ?? new Map<string, Revision>();
  store.set(qc, kept);
  return kept;
}

const keyOf = (orgId: string, messageId: string) => `${orgId}:${messageId}`;
const wordsOf = ({ body, meta, editedAt, mentionedAgentIds, mentionedUserIds }: Message): Words => ({
  body,
  meta,
  editedAt,
  mentionedAgentIds,
  mentionedUserIds,
});
const shownOf = (r: Revision): Words => r.mine.at(-1)?.words ?? r.saved;
/** The version an edit is made against: when the message was last edited, or written. */
export const versionOf = (m: Pick<Message, "editedAt" | "createdAt">) => m.editedAt ?? m.createdAt;

function keep(qc: QueryClient, key: string, revision: Revision) {
  const kept = revisionsOf(qc);
  kept.delete(key);
  kept.set(key, revision);
  // The oldest goes first, never one with an edit on its way.
  if (kept.size > KEPT) for (const [old, r] of kept) if (r.mine.length === 0) return void kept.delete(old);
}

const sameMeta = (a: Message["meta"], b: Message["meta"]) =>
  a === b || JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});

/** This copy of a message with these words; the same object when it says them already. */
function reworded(m: Message, words: Words): Message {
  if (m.deletedAt || m.local) return m;
  // Written in the thread panel, on this device alone: it stays out of the channel (`OPEN_THREAD`).
  if (m.meta?.openThread && !words.meta?.openThread) words = { ...words, meta: { ...words.meta, openThread: true } };
  if (m.body === words.body && m.editedAt === words.editedAt && sameMeta(m.meta, words.meta)) return m;
  // Who got it and who read it are of the words it had.
  return { ...m, ...words, ...(m.editedAt === words.editedAt ? {} : { delivery: undefined }) };
}

/** A list with one message's words, there, under its thread's root and in the quotes of it. */
function rewordIn(list: Message[], messageId: string, words: Words, excerpt: string | undefined): Message[] {
  let changed = false;
  const next = list.map((m) => {
    if (!m) return m;
    let now = m.id === messageId ? reworded(m, words) : m;
    const latest = now.replies?.latest;
    if (now.replies && latest?.some((r) => r.id === messageId)) {
      const replies = latest.map((r) => (r.id === messageId ? reworded(r, words) : r));
      if (replies.some((r, i) => r !== latest[i])) now = { ...now, replies: { ...now.replies, latest: replies } };
    }
    const quoted = now.meta?.replyTo as { messageId?: string; excerpt?: string } | undefined;
    if (excerpt !== undefined && quoted?.messageId === messageId && quoted.excerpt !== excerpt)
      now = { ...now, meta: { ...now.meta, replyTo: { ...quoted, excerpt } } };
    if (now !== m) changed = true;
    return now;
  });
  return changed ? next : list;
}

const holdsMessages = (q: Query) => {
  const [, , kind, list, inner] = q.queryKey;
  return kind === "channel" ? inner === "messages" || inner === "thread" : list === "range";
};

/** Puts a message's words in every copy of it held here: its conversation, its threads, older pages, pins, quotes. */
function paint(qc: QueryClient, orgId: string, channelId: string, messageId: string) {
  const revision = revisionsOf(qc).get(keyOf(orgId, messageId));
  if (!revision) return;
  const words = shownOf(revision);
  const { excerpt } = revision;
  const put = (query: Query, data: unknown) => {
    // As old, and as marked, as it was: only these words changed.
    if (data !== query.state.data) query.setState({ data });
  };
  const cache = qc.getQueryCache();
  for (const queryKey of [
    ["org", orgId, "channel", channelId],
    ["org", orgId, "threads", "range"],
  ])
    for (const query of cache.findAll({ queryKey, predicate: holdsMessages }))
      if (Array.isArray(query.state.data))
        put(query, rewordIn(query.state.data as Message[], messageId, words, excerpt));
  const older = cache.find({ queryKey: keys.olderPages(orgId, channelId), exact: true });
  const pages = older?.state.data as { pages: Message[] } | undefined;
  if (older && pages) {
    const next = rewordIn(pages.pages, messageId, words, excerpt);
    if (next !== pages.pages) put(older, { ...pages, pages: next });
  }
  const pins = cache.find({ queryKey: keys.pins(orgId, channelId), exact: true });
  const pinned = pins?.state.data as MessagePin[] | undefined;
  if (pins && pinned?.some((p) => p.messageId === messageId))
    put(
      pins,
      pinned.map((p) => (p.messageId === messageId ? { ...p, message: reworded(p.message, words) } : p)),
    );
  for (const tell of listeners.get(qc) ?? []) tell();
}

/**
 * A page of messages as the edits known here leave it: one of mine still on its way shows in a page read meanwhile, and
 * a page asked for before an edit doesn't bring the old words back.
 */
export function withRevisions(qc: QueryClient, orgId: string, list: Message[]): Message[] {
  const kept = store.get(qc);
  if (!kept?.size) return list;
  let next = list;
  for (const m of list) {
    const revision = m && kept.get(keyOf(orgId, m.id));
    if (!revision) continue;
    const saved = versionOf({ createdAt: m.createdAt, editedAt: revision.saved.editedAt });
    // The server says newer words than this app heard of (an edit made elsewhere).
    if (versionOf(m) > saved) revision.saved = wordsOf(m);
    else if (revision.mine.length === 0 && versionOf(m) === saved) continue;
    next = rewordIn(next, m.id, shownOf(revision), revision.excerpt);
  }
  return next;
}

/** Hears each edit that changed a copy held here, for the pages a screen keeps outside the cache. */
export function onRevision(qc: QueryClient, listener: () => void) {
  const all = listeners.get(qc) ?? new Set();
  listeners.set(qc, all);
  all.add(listener);
  return () => void all.delete(listener);
}

/** Shows my edit now, before the server has it. The token settles it (`settleRevision`). */
export function beginRevision(
  qc: QueryClient,
  orgId: string,
  message: Message,
  change: { body: string; attachments: readonly string[] },
): object {
  const key = keyOf(orgId, message.id);
  const known = revisionsOf(qc).get(key);
  const revision: Revision = known ?? { saved: wordsOf(message), mine: [] };
  // Opened on words newer than the ones remembered (an edit made elsewhere).
  if (known && known.mine.length === 0 && !isMine(message) && versionOf(message) > (known.saved.editedAt ?? ""))
    known.saved = wordsOf(message);
  const { artifacts, ...rest } = message.meta ?? {};
  // A file added now shows once the server answers: until then only its name is known here.
  const files = Array.isArray(artifacts) ? artifacts.filter((f) => change.attachments.includes(f?.id)) : [];
  // Later than the words it replaces, whatever this device's clock says.
  const after = Date.parse(versionOf(message)) + 1;
  const editedAt = new Date(Math.max(Date.now(), Number.isNaN(after) ? 0 : after)).toISOString();
  const body = change.body.trim();
  const words: Words = {
    ...wordsOf(message),
    body,
    meta: { ...rest, ...(files.length > 0 ? { artifacts: files } : {}) },
    editedAt,
  };
  const token = {};
  mine.set(`${message.id}:${editedAt}`, true);
  keep(qc, key, {
    ...revision,
    mine: [...revision.mine, { token, words }],
    excerpt: quoteExcerpt(listedText(body, words.meta)),
  });
  paint(qc, orgId, message.channelId, message.id);
  return token;
}

/** The versions this app made up for edits on their way: the server never heard of them. */
const mine = new BoundedMap<string, true>(KEPT);
const isMine = (m: Message) => Boolean(m.editedAt) && mine.has(`${m.id}:${m.editedAt}`);

/**
 * The version an edit goes against. Written over one of mine, it is the one the server gave that edit, or, had it been
 * refused, the one from before it; else the one the person had open, which the server refuses when the message was
 * edited elsewhere since.
 */
export function baseVersion(qc: QueryClient, orgId: string, message: Message): string {
  if (!isMine(message)) return versionOf(message);
  const saved = revisionsOf(qc).get(keyOf(orgId, message.id))?.saved;
  return saved?.editedAt ?? message.createdAt;
}

/** The server answered my edit: its words, or (refused, no answer) the ones from before. A later edit of mine stays. */
export function settleRevision(qc: QueryClient, orgId: string, message: Message, token: object, saved?: Message) {
  const key = keyOf(orgId, message.id);
  const revision = revisionsOf(qc).get(key);
  if (!revision) return;
  const rest = revision.mine.filter((m) => m.token !== token);
  const next: Revision = { ...revision, mine: rest, saved: saved ? wordsOf(saved) : revision.saved };
  next.excerpt = quoteExcerpt(listedText(shownOf(next).body, shownOf(next).meta));
  keep(qc, key, next);
  paint(qc, orgId, message.channelId, message.id);
}

const threadsIn = (data: unknown): ThreadInfo[] => {
  if (!data || typeof data !== "object") return [];
  const d = data as { id?: unknown; threads?: unknown; pages?: unknown };
  if (Array.isArray(d.threads)) return d.threads as ThreadInfo[];
  if (Array.isArray(d.pages)) return d.pages.flatMap(threadsIn);
  return typeof d.id === "string" ? [data as ThreadInfo] : [];
};

/**
 * `message.revised` with its message: every copy held here takes the new words and nothing is read again, but the lists
 * of threads that say those words (a thread's first message, its last reply) and an open "who read it". False when the
 * event brings none (an older server, a message too large for it): then the conversation reads.
 */
export function applyRevised(
  qc: QueryClient,
  orgId: string,
  event: Extract<ChannelEvent, { type: "message.revised" }>,
): boolean {
  const { channelId, message, excerpt, line } = event;
  if (!message) return false;
  const key = keyOf(orgId, message.id);
  const known = revisionsOf(qc).get(key);
  // Heard after a later edit's answer.
  if (known?.saved.editedAt && known.saved.editedAt > versionOf(message)) return true;
  const revision: Revision = { mine: known?.mine ?? [], saved: wordsOf(message), excerpt };
  // Under one of mine still on its way, its quotes say what it does.
  if (revision.mine.length > 0) revision.excerpt = known?.excerpt;
  keep(qc, key, revision);
  paint(qc, orgId, channelId, message.id);
  void qc.invalidateQueries({ queryKey: ["org", orgId, "message-history", channelId, message.id] });
  const says = (t: ThreadInfo) =>
    t.id === message.id || (t.channelId === channelId && t.lastMessage?.createdAt === message.createdAt);
  void qc.invalidateQueries({
    queryKey: keys.threads(orgId),
    predicate: (q) => q.queryKey[3] !== "range" && threadsIn(q.state.data).some(says),
  });
  if (message.meta?.forum || message.threadId)
    void qc.invalidateQueries({ queryKey: ["org", orgId, "channel", channelId, "forum", "posts"] });
  if (line) {
    const { preview, body, meta, mediaKind } = line;
    qc.setQueriesData<Channel[]>({ queryKey: keys.channels(orgId) }, (list) =>
      Array.isArray(list) && list.some((c) => c.lastMessage?.id === message.id)
        ? list.map((c) =>
            c.lastMessage?.id === message.id
              ? { ...c, lastMessage: { ...c.lastMessage, preview, meta, mediaKind } }
              : c,
          )
        : list,
    );
    qc.setQueryData<DirectMessage[]>(keys.dms(orgId), (list) =>
      list?.some((d) => d.lastMessage?.id === message.id)
        ? list.map((d) =>
            d.lastMessage?.id === message.id ? { ...d, lastMessage: { ...d.lastMessage, body, meta, mediaKind } } : d,
          )
        : list,
    );
  }
  return true;
}
