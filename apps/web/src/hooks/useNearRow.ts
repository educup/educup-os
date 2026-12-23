import { useCallback, useState } from "react";

/** A row is drawn whole this far before it scrolls into view, so it is whole when it arrives. */
const AHEAD = "600px 0px";

interface Watch {
  observer: IntersectionObserver;
  rows: Map<Element, () => void>;
}
/** One observer per box that scrolls: a page's rows, or one column's cards. */
const watches = new WeakMap<Node, Watch>();
/** Rows drawn since the last frame: what scrolls each is found for all of them at once, with the frame's styles. */
let waiting = new Map<Element, () => void>();

/** The nearest box around `row` that scrolls up and down (null: the window). `seen` holds the answer for its parents. */
function scrollerOf(row: Element, seen: Map<Element, Element | null>): Element | null {
  const parent = row.parentElement;
  if (!parent) return null;
  const known = seen.get(parent);
  if (known !== undefined) return known;
  const found = /auto|scroll/.test(getComputedStyle(parent).overflowY) ? parent : scrollerOf(parent, seen);
  seen.set(parent, found);
  return found;
}

function watchIn(scroller: Element | null, row: Element, arrived: () => void) {
  const key = scroller ?? row.ownerDocument;
  let watch = watches.get(key);
  if (!watch) {
    const rows = new Map<Element, () => void>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const tell = rows.get(entry.target);
          leave(entry.target, key);
          tell?.();
        }
      },
      { root: scroller, rootMargin: AHEAD },
    );
    watch = { observer, rows };
    watches.set(key, watch);
  }
  watch.rows.set(row, arrived);
  watch.observer.observe(row);
  return key;
}

function leave(row: Element, key: Node) {
  const watch = watches.get(key);
  if (!watch?.rows.delete(row)) return;
  if (watch.rows.size > 0) return watch.observer.unobserve(row);
  watch.observer.disconnect();
  watches.delete(key);
}

const keys = new WeakMap<Element, Node>();
function watchRow(row: Element, arrived: () => void) {
  if (waiting.size === 0)
    requestAnimationFrame(() => {
      const rows = waiting;
      waiting = new Map();
      const seen = new Map<Element, Element | null>();
      for (const [el, tell] of rows) if (el.isConnected) keys.set(el, watchIn(scrollerOf(el, seen), el, tell));
    });
  waiting.set(row, arrived);
  return () => {
    waiting.delete(row);
    const key = keys.get(row);
    if (key) leave(row, key);
  };
}

/** How many rows this tall (and this wide, in a grid) the window holds at most: the ones a page opens on. */
export const rowsOnScreen = (height: number, width = Number.POSITIVE_INFINITY) =>
  Math.ceil(window.innerHeight / height) * Math.max(1, Math.floor(window.innerWidth / width));

/**
 * Whether a row of a long list is on screen or close to it, once (it stays true): until then it holds its words and
 * its controls, for find in page, the keyboard and screen readers, and leaves out what only decorates it (faces,
 * icons, previews) or shows on hover. `first`: one of the rows the list opens on (`rowsOnScreen`), whole from the
 * start. `ref` goes on the row.
 */
export function useNearRow(first: boolean) {
  const [arrived, setArrived] = useState(false);
  const near = first || arrived;
  const ref = useCallback(
    (row: HTMLElement | null) => {
      if (!row || near) return;
      if (typeof IntersectionObserver === "undefined") return setArrived(true);
      return watchRow(row, () => setArrived(true));
    },
    [near],
  );
  return { ref, near };
}
