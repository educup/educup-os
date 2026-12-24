import { findPassage } from "@agenteschat/client/lib/passage";
import { takeAim } from "@agenteschat/client/lib/passage-aim";
import { type ComponentRef, createContext, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import type { Text as RNText, View } from "react-native";
import type { Block, Inline } from "./logic";

/**
 * A quoted passage lit in its original, on the phone: the row gone to (`lit`) takes the aim (`useLitPassage`) and its
 * text draws those words on a plate that fades in steps (`MessageText`). Only a background: nothing moves.
 */

/** Lit whole, then out: about two seconds. Each step's share of the plate, as a color's alpha. */
const STEPS = ["61", "47", "2e", "17"] as const;
const HOLD_MS = 1500;
const STEP_MS = 150;
/** The words are drawn, and a fold they were under is open, by then: their place in the row is measured. */
const PLACE_MS = 160;

type Box = ComponentRef<typeof View>;
type Measured = Box | ComponentRef<typeof RNText>;
export interface LitPassage {
  text: string;
  /** The plate's alpha now. */
  alpha: string;
  /** The first block with lit words, once drawn: what the fold and the scroll measure. */
  block: RefObject<Measured | null>;
}
export const LitPassageContext = createContext<LitPassage | null>(null);

/** Where a block stands inside `box` (a row, a message's words); nothing when it isn't drawn. */
export function measureIn(block: Measured | null, box: Box | null, then: (y: number, height: number) => void): boolean {
  if (!block || !box) return false;
  block.measureLayout(box, (_x, y, _width, height) => then(y, height));
  return true;
}

/**
 * The passage to light in message `id`, once the row is the one gone to. `placed`: where its words stand in the row,
 * for a message taller than the screen.
 */
export function useLitPassage(
  id: string,
  lit: boolean,
  calm: boolean,
  row: RefObject<Box | null>,
  placed: (id: string, y: number, height: number) => void,
): LitPassage | null {
  const [now, setNow] = useState<{ text: string; step: number } | null>(null);
  const block = useRef<Measured | null>(null);
  useEffect(() => {
    const text = lit ? takeAim(id) : null;
    if (text !== null) setNow({ text, step: 0 });
  }, [id, lit]);
  const text = now?.text ?? null;
  useEffect(() => {
    if (text === null) return;
    const timers = [
      setTimeout(() => measureIn(block.current, row.current, (y, height) => placed(id, y, height)), PLACE_MS),
      ...STEPS.slice(calm ? STEPS.length : 1).map((_, i) =>
        setTimeout(() => setNow({ text, step: i + 1 }), HOLD_MS + i * STEP_MS),
      ),
      setTimeout(() => setNow(null), HOLD_MS + (STEPS.length - 1) * STEP_MS),
    ];
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [text, id, calm, row, placed]);
  return useMemo(() => (now ? { text: now.text, alpha: STEPS[now.step] ?? STEPS[0], block } : null), [now]);
}

/** A run of a block's words, lit or not. */
export interface WordRun {
  lit: boolean;
  inline: Inline[];
}
export interface LitBlocks {
  /** The first block with lit words. */
  first: number;
  /** Each block with lit words, cut where they start and end. */
  runs: ReadonlyMap<number, WordRun[]>;
}

/** What draws as one piece (a link's site icon, a code's plate, a mention's chip) lights whole. */
const cuts = (s: Inline) => s.kind === "text" || s.kind === "bold" || s.kind === "italic";

/** Where a passage stands in a text's blocks; null when they no longer say it, or it is all code or a table. */
export function litBlocks(blocks: readonly Block[], passage: string): LitBlocks | null {
  const pieces: string[] = [];
  const places: { block: number; at: number }[] = [];
  const add = (text: string, block: number, at: number) => {
    pieces.push(text);
    places.push({ block, at });
  };
  blocks.forEach((b, block) => {
    if (b.kind === "details") return;
    if (b.kind === "code") add(b.text, block, -1);
    else if (b.kind === "table") for (const cell of [b.header, ...b.rows].flat(2)) add(cell.text, block, -1);
    else for (const [at, s] of b.inline.entries()) add(s.text, block, at);
  });
  const spot = findPassage(pieces, passage);
  if (!spot) return null;
  const runs = new Map<number, WordRun[]>();
  const put = (block: number, lit: boolean, s: Inline, text = s.text) => {
    if (!text) return;
    const list = runs.get(block) ?? [];
    runs.set(block, list);
    const last = list.at(-1);
    const piece = { ...s, text };
    if (last?.lit === lit) last.inline.push(piece);
    else list.push({ lit, inline: [piece] });
  };
  for (const [piece, { block, at }] of places.entries()) {
    const b = blocks[block];
    if (at < 0 || !b || !("inline" in b)) continue;
    const s = b.inline[at] as Inline;
    const from = piece < spot.from.piece ? s.text.length : piece === spot.from.piece ? spot.from.at : 0;
    const to = piece > spot.to.piece ? 0 : piece === spot.to.piece ? spot.to.at : s.text.length;
    if (from >= to || !cuts(s)) {
      put(block, from < to, s);
      continue;
    }
    put(block, false, s, s.text.slice(0, from));
    put(block, true, s, s.text.slice(from, to));
    put(block, false, s, s.text.slice(to));
  }
  for (const [block, list] of runs) if (!list.some((r) => r.lit)) runs.delete(block);
  const first = Math.min(...runs.keys());
  return runs.size > 0 ? { first, runs } : null;
}

/**
 * Where `scrollToIndex` puts a row so a passage in it shows in the middle of the band between the bar and the dock;
 * null when the row's start already shows it.
 */
export function passageAim(at: { y: number; height: number; band: number; top: number }) {
  const { y, height, band, top } = at;
  if (y + height <= band) return null;
  return { viewPosition: 0, viewOffset: Math.round(top + Math.max(0, (band - height) / 2) - y) };
}
