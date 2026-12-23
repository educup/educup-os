import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";

/** The longest a piece waits for the frame before it to be painted (ms): a computer slow to paint still gets the rest. */
const PAINT_WAIT_MS = 32;
/** How long a box's width stands still before its pieces are measured again (ms). */
const WIDTH_STILL_MS = 600;
/** The kit's `ResizeHandle` while someone drags it: the width isn't the one that stays, however long it stands still. */
const HELD_HANDLE = ".ac-resize[data-active]";

/**
 * A long list drawn in pieces: the first one at once, then one more after each paint, so what is on screen shows in a
 * moment and the page keeps answering while the rest comes in under it. `drawn`: how many are on the page. `laying`: the
 * one whose turn it is to be measured (`usePieceHeight`); the browser may skip any other out of sight. All of them take
 * that turn again when their heights change: the list drawn another way (`way`), or its `box` another width.
 */
export function useInPieces(total: number, way: unknown, box: RefObject<HTMLElement | null>) {
  const [turn, setTurn] = useState({ laying: 0, drawn: 1, way });
  const now = turn.way === way ? turn : { ...turn, laying: 0, way };
  if (now !== turn) setTurn(now);
  const { laying } = now;
  useEffect(() => {
    if (laying >= total) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = () => setTurn((t) => ({ ...t, laying: laying + 1, drawn: Math.max(t.drawn, laying + 2) }));
    // A task after the frame, not in it: the frame is painted before the next piece is made.
    const frame = requestAnimationFrame(() => {
      clearTimeout(timer);
      timer = setTimeout(next, 0);
    });
    timer = setTimeout(next, PAINT_WAIT_MS);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [laying, total]);
  useEffect(() => {
    const el = box.current;
    if (total < 2 || !el || typeof ResizeObserver === "undefined") return;
    let width: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(([entry]) => {
      const next = entry?.contentRect.width;
      if (next === width) return;
      const first = width === undefined;
      width = next;
      if (first) return;
      clearTimeout(timer);
      // Measured again at a width already gone: those turns stop, and start over once this one stays.
      setTurn((t) => (t.drawn >= total && t.laying < total ? { ...t, laying: total } : t));
      const settle = () => {
        timer = setTimeout(() => {
          if (document.querySelector(HELD_HANDLE)) settle();
          else setTurn((t) => ({ ...t, laying: 0 }));
        }, WIDTH_STILL_MS);
      };
      settle();
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [total, box]);
  return now;
}

/** A piece's box, which keeps the height it has on its turn (`laying`) for whenever the browser skips it. */
export function usePieceHeight(laying: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (laying && el) el.style.containIntrinsicBlockSize = `${el.getBoundingClientRect().height}px`;
  }, [laying]);
  return ref;
}

/** `list` cut in pieces of `size`, the last one with what is left. */
export function piecesOf<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}
