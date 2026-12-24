import { shownWhole } from "@agenteschat/client/lib/message-length";
import { findPassage } from "@agenteschat/client/lib/passage";
import { takeAim } from "@agenteschat/client/lib/passage-aim";
import { prefersReducedMotion } from "@agenteschat/ui";
import { useEffect } from "react";

/**
 * A quoted passage lit in its original. Every road to a message ends at `highlightMessage`, which lights the words the
 * quote aimed at there (`landPassage`).
 */

const folded = new Map<string, () => void>();

/** A folded message opens when a passage in its folded part is gone to. */
export function useOpensForPassage(id: string, open: () => void) {
  useEffect(() => {
    folded.set(id, open);
    return () => {
      if (folded.get(id) === open) folded.delete(id);
    };
  });
}

/** The fade at the end of folded words (`.msg-clip--cut`): what stands in it doesn't read. */
const FOLD_FADE = 128;
/** The words wait for what is still being drawn (a long answer comes in parts, a fold opens) this many frames. */
const TRIES = 8;

/** The passage in the words of `row` as they are drawn; the names over the quotes in it are no words of its own. */
export function passageRange(row: Element, text: string): { range: Range; words: HTMLElement } | null {
  for (const words of row.querySelectorAll<HTMLElement>(".md--message")) {
    const nodes: Text[] = [];
    const walker = document.createTreeWalker(words, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      if (!node.parentElement?.closest(".passage__who")) nodes.push(node as Text);
    const spot = findPassage(
      nodes.map((n) => n.data),
      text,
    );
    if (!spot) continue;
    const range = document.createRange();
    range.setStart(nodes[spot.from.piece] as Text, spot.from.at);
    range.setEnd(nodes[spot.to.piece] as Text, spot.to.at);
    return { range, words };
  }
  return null;
}

/**
 * The message is on screen: the passage aimed at, if any, comes to the middle of the list and lights up. Words not found
 * (the message was edited) leave the message lit as a whole, as a reply's quote does. `placed`: after each scroll.
 */
export function landPassage(scroller: HTMLElement, messageId: string, placed: () => void) {
  const text = takeAim(messageId);
  if (text === null) return;
  let tries = 0;
  const later = () => {
    if (tries++ < TRIES) requestAnimationFrame(() => setTimeout(look, 0));
  };
  const look = () => {
    const row = scroller.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`);
    if (!row) return later();
    const found = passageRange(row, text);
    const open = row.querySelector(".msg-clip__more") ? folded.get(messageId) : undefined;
    if (open) {
      const cut = row.querySelector(".msg-clip--cut");
      // Cut by its height, the words are all there, some under the fold. Folded to its first paragraph, the rest isn't
      // drawn: it opens to be looked in.
      const under = cut
        ? found !== null && found.range.getBoundingClientRect().bottom > cut.getBoundingClientRect().bottom - FOLD_FADE
        : found === null;
      if (under) {
        shownWhole.add(messageId);
        open();
        return later();
      }
    }
    if (!found) return later();
    const { range } = found;
    range.startContainer.parentElement?.closest("details:not([open])")?.setAttribute("open", "");
    const box = range.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    if (box.top < view.top || box.bottom > view.bottom) {
      scroller.scrollTop += box.top + Math.min(box.height, view.height) / 2 - (view.top + view.height / 2);
      placed();
    }
    lightRange(row, range);
  };
  later();
}

/** Lit whole, then out in steps: about two seconds. The names are the `::highlight()` rules of passage.css. */
const STEPS = ["passage-lit", "passage-lit-2", "passage-lit-3", "passage-lit-4"] as const;
const HOLD_MS = 1500;
const STEP_MS = 150;
let putOut: (() => void) | null = null;

/** Paints the words where they stand: no element goes in or changes size. One passage at a time. */
function lightRange(row: HTMLElement, range: Range) {
  putOut?.();
  const calm = prefersReducedMotion();
  const timers: ReturnType<typeof setTimeout>[] = [];
  const total = HOLD_MS + STEP_MS * (STEPS.length - 1);
  const registry = typeof CSS === "undefined" ? undefined : CSS.highlights;
  let clear: () => void;
  if (registry && typeof Highlight === "function") {
    clear = () => {
      for (const name of STEPS) registry.delete(name);
    };
    const step = (i: number) => {
      clear();
      const name = STEPS[i];
      if (name) registry.set(name, new Highlight(range));
    };
    step(0);
    if (!calm)
      for (let i = 1; i < STEPS.length; i++) timers.push(setTimeout(() => step(i), HOLD_MS + STEP_MS * (i - 1)));
  } else {
    // No custom highlights in this engine: a plate over each line of the words, out of the layout.
    const over = document.createElement("div");
    over.className = "passage-boxes";
    over.setAttribute("aria-hidden", "true");
    const from = row.getBoundingClientRect();
    for (const r of range.getClientRects()) {
      const box = document.createElement("span");
      Object.assign(box.style, {
        left: `${r.left - from.left}px`,
        top: `${r.top - from.top}px`,
        width: `${r.width}px`,
        height: `${r.height}px`,
      });
      over.append(box);
    }
    row.append(over);
    clear = () => over.remove();
  }
  const done = () => {
    for (const timer of timers) clearTimeout(timer);
    clear();
    if (putOut === done) putOut = null;
  };
  timers.push(setTimeout(done, total));
  putOut = done;
}
