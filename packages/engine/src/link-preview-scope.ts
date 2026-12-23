import { writtenUrls } from "@agenteschat/adapters";
import { and, type Database, desc, eq, inArray, isNull, or, type SQL, schema, sql } from "@agenteschat/db";
import { githubRef } from "@agenteschat/live/github";
import { requireChannelAccess } from "./channels";
import { isConfidential } from "./confidential";
import { personalDmSql } from "./dms";
import { ForbiddenError, NotFoundError } from "./errors";
import { linkPreviewKey } from "./link-previews";
import { ownTyped } from "./message-origin";
import { postedBySql } from "./message-place";
import { getMessage, type Message } from "./messages";
import { personalAgentOwners, privateAgentFor, requirePersonalCardRead } from "./personal-agents/activity";
import { heldWordsForPeople } from "./personal-agents/held-text";
import { WEB_FETCH_TOOL, WEB_SEARCH_TOOL } from "./web-tools";

const { agentRunSteps, channels, messages } = schema;

// GitHub fragments select different comments, reviews and line ranges. A message
// containing only the base URL does not authorize querying arbitrary child IDs.
function sourceKey(raw: string) {
  const key = linkPreviewKey(raw);
  return key && githubRef(raw) ? key + new URL(raw).hash : key;
}

/** Messages before an agent's where a person may have written its link: its thread's, the channel's top-level ones. */
const THREAD_LIMIT = 200;
const CHANNEL_LIMIT = 50;

/** Our web tools, whose `data.urls` are the addresses they found or opened. */
const WEB_TOOLS = [WEB_SEARCH_TOOL, WEB_FETCH_TOOL];
/** Browser tools whose `data.url` is the page the browser shows (others may repeat an address the agent gave). */
const PAGE_TOOLS = ["browser_open", "browser_do", "browser_read"];

/**
 * The words of a message its person typed. Quoted lines repeat someone else's message, and an answer given on an
 * agent's card carries the card's text. A quoted line ends at `\n` (`quoteLines`), not at the other breaks `.` stops at.
 */
const typedWords = (m: Pick<Message, "authorType" | "origin" | "meta" | "body">) =>
  ownTyped(m) && !m.meta.choiceReply && !m.meta.blockReply ? m.body.replace(/^[ \t]*>[^\n]*/gm, "") : "";

/**
 * Whether the server may read `url` for the card under this message (ADR 0278 §8): the person reads the message, the
 * address is in it, and no agent made the address up. A link a person typed counts in their own message, and in
 * someone else's when they typed it before in the same conversation; an agent's also counts when its run got that exact
 * address from a web search or opened it. Anything else a tool returned doesn't: an agent can write an address
 * somewhere and read it back.
 */
export const mayPreviewLink = (db: Database, userId: string, orgId: string, messageId: string, url: string) =>
  previewScope(db, userId, orgId, [messageId])(messageId, url);

/** `read`'s answer for each key, asked for once. */
function once<K, V>(read: (key: K) => Promise<V>): (key: K) => Promise<V> {
  const asked = new Map<K, Promise<V>>();
  return (key) => {
    const answer = asked.get(key) ?? read(key);
    asked.set(key, answer);
    return answer;
  };
}

/**
 * `mayPreviewLink` for the links one request asks for together, in these messages: the same rule for each, and what
 * several of them ask alike (the messages, their channel, what a run reached) read once. For that request alone: made
 * again for the next one, and for a check after a site answered, so an access lost meanwhile is a refusal.
 */
export function previewScope(db: Database, userId: string, orgId: string, messageIds: readonly string[]) {
  let asked: Promise<Map<string, Message>> | undefined;
  const messagesOf = async () => {
    const rows = await db
      .select()
      .from(messages)
      .where(and(eq(messages.orgId, orgId), inArray(messages.id, [...new Set(messageIds)])));
    return new Map((await heldWordsForPeople(db, orgId, rows, userId)).map((m) => [m.id, m]));
  };
  const allowed = async (check: Promise<unknown>) => {
    try {
      await check;
      return true;
    } catch (error) {
      if (error instanceof ForbiddenError || error instanceof NotFoundError) return false;
      throw error;
    }
  };
  const inChannel = once((channelId: string) =>
    allowed(requireChannelAccess(db, userId, orgId, channelId, { fresh: true })),
  );
  const ownersOf = once((agentId: string) => personalAgentOwners(db, orgId, [agentId]));
  const reached = once((m: Message) => reachedByRun(db, m));
  const typed = once((m: Message) => typedBefore(db, m));
  return async (messageId: string, url: string): Promise<boolean> => {
    const key = sourceKey(url);
    if (!key) return false;
    asked ??= messagesOf();
    const m = (await asked).get(messageId);
    const includes = (body: string) => writtenUrls(body).some((href) => sourceKey(href) === key);
    if (!m || m.deletedAt || !includes(m.body)) return false;
    if (Array.isArray(m.meta.suppressedPreviews) && m.meta.suppressedPreviews.includes(url)) return false;
    if (!(await inChannel(m.channelId))) return false;
    if (!(await allowed(requirePersonalCardRead(db, orgId, m, userId)))) return false;
    if (includes(typedWords(m))) return true;
    if (m.authorAgentId && m.agentRunId) {
      const owners = await ownersOf(m.authorAgentId);
      if (!privateAgentFor(owners, m.authorAgentId, userId) && (await reached(m)).some((r) => r.key === key))
        return true;
    }
    return (await typed(m)).has(key);
  };
}

/** The most links of one message whose sites are named (`messageSites`). */
const SITES_PER_MESSAGE = 50;

/**
 * The hosts a new message names for their icons (ADR 0278 §9), by the rule above: the links its person typed, or the
 * ones its agent's run found by a web search or opened, with the pages its browser showed. Never a confidential
 * thread's.
 */
export async function messageSites(db: Database, orgId: string, messageId: string): Promise<string[]> {
  const m = await getMessage(db, orgId, messageId);
  if (!m || m.deletedAt || isConfidential(m.meta)) return [];
  if (m.authorAgentId && (await personalAgentOwners(db, orgId, [m.authorAgentId])).has(m.authorAgentId)) return [];
  const [personalDm] = await db
    .select({ id: channels.id })
    .from(channels)
    .where(and(eq(channels.id, m.channelId), eq(channels.orgId, orgId), personalDmSql));
  if (personalDm) return [];
  const keys = new Set(writtenUrls(typedWords(m)).flatMap((u) => sourceKey(u) ?? []));
  const written = new Set(writtenUrls(m.body).flatMap((u) => sourceKey(u) ?? []));
  if (m.authorType === "agent" && (written.size > 0 || m.meta.browser)) {
    for (const { key, page } of await reachedByRun(db, m)) if (page || written.has(key)) keys.add(key);
  }
  return [...new Set([...keys].map((key) => new URL(key).hostname))].slice(0, SITES_PER_MESSAGE);
}

/** The addresses an agent's run got from a web search or opened; `page`: its browser showed it. */
async function reachedByRun(db: Database, m: Message): Promise<{ key: string; page: boolean }[]> {
  if (m.authorType !== "agent" || !m.agentRunId) return [];
  const name = sql<string>`${agentRunSteps.data}->>'name'`;
  const steps = await db
    .select({ name, data: sql<{ url?: unknown; urls?: unknown } | null>`${agentRunSteps.data}->'data'` })
    .from(agentRunSteps)
    .where(
      and(
        eq(agentRunSteps.orgId, m.orgId),
        eq(agentRunSteps.runId, m.agentRunId),
        eq(agentRunSteps.kind, "tool_result"),
        inArray(name, [...WEB_TOOLS, ...PAGE_TOOLS]),
        sql`${agentRunSteps.data}->>'isError' is distinct from 'true'`,
      ),
    );
  return steps.flatMap(({ name, data }) => {
    const page = !WEB_TOOLS.includes(name);
    const urls: unknown = page ? [data?.url] : data?.urls;
    if (!Array.isArray(urls)) return [];
    return urls.flatMap((u) => {
      const key = typeof u === "string" ? sourceKey(u) : null;
      return key ? [{ key, page }] : [];
    });
  });
}

/** The addresses people typed in this conversation before the message. */
async function typedBefore(db: Database, m: Message): Promise<Set<string>> {
  const before = (place: SQL | undefined, limit: number) =>
    db
      .select({ authorType: messages.authorType, origin: messages.origin, meta: messages.meta, body: messages.body })
      .from(messages)
      .where(
        and(
          eq(messages.orgId, m.orgId),
          eq(messages.channelId, m.channelId),
          isNull(messages.deletedAt),
          postedBySql(messages, m),
          place,
        ),
      )
      .orderBy(desc(messages.createdAt))
      .limit(limit);
  const found = await Promise.all([
    m.threadId ? before(or(eq(messages.id, m.threadId), eq(messages.threadId, m.threadId)), THREAD_LIMIT) : [],
    before(isNull(messages.threadId), CHANNEL_LIMIT),
  ]);
  return new Set(found.flat().flatMap((b) => writtenUrls(typedWords(b)).flatMap((u) => sourceKey(u) ?? [])));
}
