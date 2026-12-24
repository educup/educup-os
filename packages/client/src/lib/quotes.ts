import { quoteLines } from "@agenteschat/ui/markdown";
import { useCallback, useSyncExternalStore } from "react";
import type { ReplyRef } from "../api/types";

export { quoteLines };

/**
 * "Citar": a passage selected in a message or a document waits as a card over the composer (`useQuoteCards`, per draft,
 * while the app runs), the draft's own words untouched. Sent, the cards go before the words as Markdown quote lines
 * (`quotedMessage`), each with where it came from in `meta.quotes`: agents, notifications, search and older apps read
 * the same message as ever.
 */

/** The most quotes one message carries (the server's limit too). */
export const MAX_QUOTES = 20;
/** The most characters of one quoted passage (the server's limit too). */
export const QUOTE_CHARS = 1000;

/** Where a passage came from. Who wrote it, its thread and a file's title are what the server writes too. */
export type QuoteSource =
  | {
      kind: "message";
      messageId: string;
      threadId?: string | null;
      author?: ReplyRef["author"];
      authorName?: string;
    }
  | { kind: "file"; artifactId: string; title?: string };

export interface DraftQuote {
  text: string;
  line?: number;
  source: QuoteSource;
}

/** The passage as quoted: trimmed, one blank line at most between its lines, cut at `QUOTE_CHARS`. */
export function quotePassage(raw: string): string {
  const text = raw
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text.length > QUOTE_CHARS ? `${text.slice(0, QUOTE_CHARS - 1).trimEnd()}…` : text;
}

/**
 * A message with its quotes: each passage on quote lines of its own, a blank line between two, then the words right
 * under the last one. `quotes` says the line each starts at. Words that open with a quote of their own keep a blank
 * line before them, or the two would be one.
 */
export function quotedMessage<T extends DraftQuote>(
  cards: readonly T[],
  words: string,
): { body: string; quotes: DraftQuote[] } {
  let line = 0;
  const quotes = cards.map(({ text, source }) => {
    const quote = { text, source, line };
    line += text.split("\n").length + 1;
    return quote;
  });
  const head = quotes.map((q) => quoteLines(q.text)).join("\n\n");
  const said = words.trim();
  if (!head || !said) return { body: head || said, quotes };
  return { body: `${head}${said.startsWith(">") ? "\n\n" : "\n"}${said}`, quotes };
}

/** `quotedMessage` undone, for a message that comes back to the composer; one written otherwise comes back whole. */
export function unquotedMessage(
  body: string,
  meta: Record<string, unknown> | undefined,
): { quotes: DraftQuote[]; words: string } {
  const quotes = quotesOf(meta).flatMap((q) => (q.source ? [{ text: q.text, source: q.source }] : []));
  const head = quotedMessage(quotes, "").body;
  if (!head || (body !== head && !body.startsWith(`${head}\n`))) return { quotes: [], words: body };
  return { quotes, words: body.slice(head.length).trim() };
}

/** `meta.quotes` where well formed; `source` null when what is there doesn't say where the passage came from. */
export function quotesOf(
  meta: Record<string, unknown> | null | undefined,
): { text: string; line?: number; source: QuoteSource | null }[] {
  if (!Array.isArray(meta?.quotes)) return [];
  return (meta.quotes as (Partial<DraftQuote> | null)[]).flatMap((q) => {
    if (typeof q?.text !== "string" || !q.text.trim()) return [];
    const from = q.source as Record<string, unknown> | undefined;
    const known =
      (from?.kind === "message" && typeof from.messageId === "string") ||
      (from?.kind === "file" && typeof from.artifactId === "string");
    return [
      {
        text: q.text,
        ...(typeof q.line === "number" ? { line: q.line } : {}),
        source: known ? (q.source as QuoteSource) : null,
      },
    ];
  });
}

/** A passage waiting over the composer. `id` tells it from the others of its draft. */
export interface QuoteCard extends DraftQuote {
  id: number;
}

const NONE: readonly QuoteCard[] = [];
const waiting = new Map<string, readonly QuoteCard[]>();
const listeners = new Map<string, Set<() => void>>();
let lastId = 0;

function put(key: string, cards: readonly QuoteCard[]) {
  if (cards.length > 0) waiting.set(key, cards);
  else if (!waiting.delete(key)) return;
  for (const l of listeners.get(key) ?? []) l();
}

const idOf = (s: QuoteSource) => (s.kind === "message" ? s.messageId : s.artifactId);

/** The cards of the draft `key`. */
export const quoteCards = (key: string): readonly QuoteCard[] => waiting.get(key) ?? NONE;

/** Puts passages over the draft `key`'s composer, the same one of the same source once; "full" past `MAX_QUOTES`. */
export function addQuoteCards(key: string, quotes: readonly DraftQuote[]): "added" | "full" {
  const cards = [...quoteCards(key)];
  let full = false;
  for (const { text: raw, source } of quotes) {
    const text = quotePassage(raw);
    if (!text || cards.some((c) => c.text === text && idOf(c.source) === idOf(source))) continue;
    if (cards.length >= MAX_QUOTES) full = true;
    else cards.push({ id: ++lastId, text, source });
  }
  put(key, cards);
  return full ? "full" : "added";
}

/** Its ×. */
export const removeQuoteCard = (key: string, id: number) =>
  put(
    key,
    quoteCards(key).filter((c) => c.id !== id),
  );

/** The draft was sent or dropped. */
export const forgetQuotes = (key: string) => put(key, NONE);

/** Forgets every draft's (signing out, tests). */
export function forgetAllQuotes() {
  for (const key of [...waiting.keys()]) forgetQuotes(key);
}

export function useQuoteCards(key: string): readonly QuoteCard[] {
  const subscribe = useCallback(
    (changed: () => void) => {
      const set = listeners.get(key) ?? new Set();
      listeners.set(key, set.add(changed));
      return () => {
        set.delete(changed);
        if (set.size === 0) listeners.delete(key);
      };
    },
    [key],
  );
  const read = useCallback(() => quoteCards(key), [key]);
  return useSyncExternalStore(subscribe, read, read);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `meta.quotes` of a message being sent, as `chat.post` takes it: the passage and its source's id. */
export function postedQuotes(
  meta: Record<string, unknown> | undefined,
): { text: string; line?: number; messageId?: string; artifactId?: string }[] {
  const list = meta?.quotes;
  if (!Array.isArray(list)) return [];
  return list.flatMap((q: Partial<DraftQuote>) => {
    if (!q || typeof q.text !== "string" || !q.source) return [];
    const id = q.source.kind === "message" ? q.source.messageId : q.source.artifactId;
    // A message still on its way has no id the server knows.
    if (typeof id !== "string" || !UUID.test(id)) return [];
    return [
      q.source.kind === "message"
        ? { text: q.text, line: q.line, messageId: id }
        : { text: q.text, line: q.line, artifactId: id },
    ];
  });
}
