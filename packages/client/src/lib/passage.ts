import { locateQuotedPassages, parseMarkdown } from "@agenteschat/ui/markdown";
import { QUOTE_CHARS, type QuoteSource, quotesOf } from "./quotes";

/**
 * A passage quoted in a message, on its way back to where it was said: which of the message's blocks are quotes with a
 * known source (`passageBlocks`, `passageParts`), and where a passage's words stand in the original (`findPassage`).
 */
export interface PassageRef {
  text: string;
  source: QuoteSource | null;
}

type Placed = PassageRef & { block: number; from: number; to: number };

/** The blockquotes that are exactly one passage of `meta.quotes`; any other is one the person typed. */
function placedPassages(body: string, meta: Record<string, unknown> | null | undefined): Placed[] {
  const quotes = quotesOf(meta);
  if (quotes.length === 0) return [];
  const stored = locateQuotedPassages(body, quotes);
  // Edited here a moment ago, or before edits kept the lines: by its words, where they are quoted once.
  const loose = stored.some((q) => q.line === undefined) ? locateQuotedPassages(body, quotes, "unique") : stored;
  const at = new Map<number, PassageRef>();
  stored.forEach((q, i) => {
    const line = q.line ?? loose[i]?.line;
    if (line !== undefined && !at.has(line)) at.set(line, q);
  });
  if (at.size === 0) return [];
  // The lines count from the first with words.
  const lead = (/^\s*/.exec(body)?.[0].match(/\r\n?|\n/g) ?? []).length;
  return parseMarkdown(body, { breaks: true, details: true, ranges: true }).flatMap((b, block) => {
    const [from, to] = b.range;
    const quote = b.type === "quote" ? at.get(from - lead) : undefined;
    if (!quote || quote.text.replace(/\r\n?/g, "\n").split("\n").length !== to - from) return [];
    return [{ text: quote.text, source: quote.source, block, from, to }];
  });
}

/** The passages of a message by the place of their block among the parsed ones (`parseMarkdown`); null with none. */
export function passageBlocks(
  body: string,
  meta: Record<string, unknown> | null | undefined,
): ReadonlyMap<number, PassageRef> | null {
  const placed = placedPassages(body, meta);
  return placed.length > 0 ? new Map(placed.map((p) => [p.block, { text: p.text, source: p.source }])) : null;
}

/** A message cut at its passages: its words between them, and each passage; null with none. */
export type PassagePart = { body: string; passage?: PassageRef };
export function passageParts(body: string, meta: Record<string, unknown> | null | undefined): PassagePart[] | null {
  const placed = placedPassages(body, meta);
  if (placed.length === 0) return null;
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const parts: PassagePart[] = [];
  let next = 0;
  const words = (to: number) => {
    const text = lines.slice(next, to).join("\n");
    if (text.trim()) parts.push({ body: text.replace(/^\n+|\s+$/g, "") });
  };
  for (const p of placed) {
    words(p.from);
    parts.push({ body: p.text, passage: { text: p.text, source: p.source } });
    next = p.to;
  }
  words(lines.length);
  return parts;
}

/** A place in a text drawn in pieces: the piece, and the letter in it. */
export interface PassagePoint {
  piece: number;
  at: number;
}
export interface PassageSpot {
  from: PassagePoint;
  /** Right after its last letter. */
  to: PassagePoint;
}

const LETTER = /[\p{L}\p{N}]/u;
/** Spaces and breaks, which a selection writes otherwise than the page draws them, and the marks no one sees. */
const UNSEEN = /\s|\u200b|\u200c|\u200d|\u200e|\u200f|\u2060|\ufe0f/;
const drawn = (c: string) => !UNSEEN.test(c);
const letter = (c: string) => LETTER.test(c);
/** "• item", "2. item": the marks a selection carries and a list draws outside its words. */
const LIST_MARK = /^\s*(?:[•*+-]|\d+[.)])\s+/gm;

/** The kept letters of `pieces` in one text, lower case, and where each came from. */
function flatten(pieces: readonly string[], keep: (c: string) => boolean) {
  const from: PassagePoint[] = [];
  const size: number[] = [];
  let text = "";
  pieces.forEach((words, piece) => {
    let at = 0;
    for (const c of words) {
      if (keep(c)) {
        const low = c.toLowerCase();
        text += low;
        for (let i = 0; i < low.length; i++) {
          from.push({ piece, at });
          size.push(c.length);
        }
      }
      at += c.length;
    }
  });
  return { text, from, size };
}

/**
 * Where `passage` stands in a text as drawn (`pieces`: its runs of words, in order), whatever cuts them: bold, links,
 * blocks, breaks. Its first place as whole words, else its first place; as written first, then by its letters alone (a
 * list's marks, a cut at the length limit). Null when the text no longer says it.
 */
export function findPassage(pieces: readonly string[], passage: string): PassageSpot | null {
  const words = passage.length >= QUOTE_CHARS ? passage.replace(/…$/, "") : passage;
  for (const [said, keep] of [
    [words, drawn],
    [words, letter],
    [words.replace(LIST_MARK, ""), letter],
  ] as const) {
    const wanted = flatten([said], keep).text;
    if (!wanted) continue;
    const { text, from, size } = flatten(pieces, keep);
    let first: PassageSpot | null = null;
    for (let i = text.indexOf(wanted); i >= 0; i = text.indexOf(wanted, i + 1)) {
      const end = i + wanted.length - 1;
      const start = from[i] as PassagePoint;
      const last = from[end] as PassagePoint;
      const spot = { from: start, to: { piece: last.piece, at: last.at + (size[end] as number) } };
      const before = pieces[start.piece]?.slice(0, start.at) ?? "";
      const after = pieces[last.piece]?.slice(spot.to.at) ?? "";
      const inWord =
        (/[\p{L}\p{N}]$/u.test(before) && letter(String.fromCodePoint(wanted.codePointAt(0) ?? 0))) ||
        (/^[\p{L}\p{N}]/u.test(after) && /[\p{L}\p{N}]$/u.test(wanted));
      if (!inWord) return spot;
      first ??= spot;
    }
    if (first) return first;
  }
  return null;
}
