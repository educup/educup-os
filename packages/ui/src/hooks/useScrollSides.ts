import { type RefObject, useEffect, useRef, useState } from "react";
import { watchSize } from "./sizeWatch";

/** The ends of a sideways scroller with more past them; undefined: it all fits, or it isn't drawn yet. */
export type ScrollSides = "start" | "end" | "both" | undefined;

function readSides(el: HTMLElement): ScrollSides {
  const start = el.scrollLeft > 1;
  const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
  return start && end ? "both" : start ? "start" : end ? "end" : undefined;
}

/**
 * Which ends of a sideways scroller have more past them, kept as it scrolls or resizes (and as its content does):
 * what fades at its edges and which arrows it offers (a carousel, the task board, a table in a message). Shown again
 * (a conversation kept behind another), it keeps its answer and checks it against the frame's own layout (`watchSize`).
 */
export function useScrollSides(ref: RefObject<HTMLElement | null>): ScrollSides {
  const [sides, setSides] = useState<ScrollSides>(undefined);
  // The scroller it answered for, and its answer.
  const known = useRef<{ el: HTMLElement; sides: ScrollSides } | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const look = () => {
      // Its pane just hidden: nothing to read, it keeps its answer.
      if (!el.isConnected || el.checkVisibility?.() === false) return;
      const now = readSides(el);
      if (known.current?.el === el && known.current.sides === now) return;
      return () => {
        known.current = { el, sides: now };
        setSides(now);
      };
    };
    const again = known.current?.el === el;
    const stops = [el, el.firstElementChild].map((node) => node && watchSize(node, look));
    if (!again || !stops[0]) look()?.();
    const onScroll = () => look()?.();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      for (const stop of stops) stop?.();
      el.removeEventListener("scroll", onScroll);
    };
  }, [ref]);
  return sides;
}
