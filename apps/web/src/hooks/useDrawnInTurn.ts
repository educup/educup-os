import { type RefObject, useEffect, useRef } from "react";
import { preloading } from "@/lib/lazy-dialog";

/** How long the drawing of rows holds the page at a time (ms): under a frame, whatever the computer. */
const AT_A_TIME_MS = 8;
/** How long after the last key, press or scroll the person is taken to be reading (ms). */
const STILL_MS = 700;
/** How long to wait for a page that is never idle (ms). */
const AT_LATEST_MS = 2_000;
const BUSY = ["keydown", "pointerdown", "wheel", "touchmove", "scroll"] as const;
const RESIZE_HANDLE = ".ac-resize";

function whenIdle(run: () => void): () => void {
  if (typeof requestIdleCallback !== "function") {
    const timer = setTimeout(run, 0);
    return () => clearTimeout(timer);
  }
  const handle = requestIdleCallback(run, { timeout: AT_LATEST_MS });
  return () => cancelIdleCallback(handle);
}

/**
 * Draws a long list's rows out of sight a few at a time, once the page is quiet, and marks each (`data-drawn`).
 * For rows the browser skips until then (`content-visibility: auto` on the ones not marked): the page opens with what
 * is in sight, and still ends whole. It has to: a row skipped is empty for a screen reader, with no words and no
 * buttons, though find in page and the keyboard reach it. A row must be as tall skipped as drawn, or what is read moves.
 * For tens of them, each a block of lines, not hundreds: each turn has Chrome lay out the whole list again, and one of
 * 500 rows held a slow computer for 200 ms every time.
 *
 * It waits for the styles that come after the page (`preloading`), each of which styles all that is drawn again, and
 * for the person to stop typing and scrolling. While the window or a panel takes another size the rows are skipped
 * again, or each of its frames would lay them all out.
 */
export function drawInTurn(box: HTMLElement, rows: string) {
  let cancel: (() => void) | null = null;
  let last = 0;
  const later = (ms: number) => {
    const timer = setTimeout(turn, ms);
    cancel = () => clearTimeout(timer);
  };
  function turn() {
    cancel = null;
    const still = last + STILL_MS - performance.now();
    if (last > 0 && still > 0) return later(still);
    if (preloading() || document.querySelector(`${RESIZE_HANDLE}[data-active]`)) return later(STILL_MS);
    const end = performance.now() + AT_A_TIME_MS;
    for (const row of box.querySelectorAll<HTMLElement>(rows)) {
      if (row.dataset.drawn !== undefined) continue;
      if (performance.now() >= end) {
        cancel = whenIdle(turn);
        return;
      }
      row.dataset.drawn = "";
      // Styled and laid out here, so the time it takes counts.
      void row.offsetHeight;
    }
  }
  /** Rows came, or were made again: their turn comes too. */
  const look = () => {
    cancel ??= whenIdle(turn);
  };
  const skipAgain = () => {
    for (const row of box.querySelectorAll<HTMLElement>(rows)) delete row.dataset.drawn;
    last = performance.now();
    look();
  };
  const busy = () => {
    last = performance.now();
  };
  const grab = (e: Event) => {
    if (e.target instanceof Element && e.target.closest(RESIZE_HANDLE)) skipAgain();
  };
  for (const type of BUSY) window.addEventListener(type, busy, { capture: true, passive: true });
  for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, grab, { capture: true, passive: true });
  window.addEventListener("resize", skipAgain);
  look();
  return {
    look,
    stop() {
      cancel?.();
      for (const type of BUSY) window.removeEventListener(type, busy, { capture: true });
      for (const type of ["pointerdown", "keydown"]) window.removeEventListener(type, grab, { capture: true });
      window.removeEventListener("resize", skipAgain);
    },
  };
}

/** `drawInTurn` for the rows (a selector) inside `box`, those there as it shows and those that come after. */
export function useDrawnInTurn(box: RefObject<HTMLElement | null>, rows: string) {
  const turns = useRef<ReturnType<typeof drawInTurn> | null>(null);
  useEffect(() => {
    if (!box.current) return;
    const own = drawInTurn(box.current, rows);
    turns.current = own;
    return () => {
      own.stop();
      turns.current = null;
    };
  }, [box, rows]);
  // At every drawing: a filter taken off, or a piece just made, brings rows never drawn.
  useEffect(() => turns.current?.look());
}
