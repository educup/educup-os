import { type RefObject, useLayoutEffect, useRef } from "react";
import { type Look, lookSoon, watchSize } from "./sizeWatch";

/** How far it scrolls either way, read apart from the flags it sets: an unchanged flag is never written again. */
function lookAtEdges(el: HTMLElement, axis: "x" | "y"): ReturnType<Look> {
  if (!el.isConnected) return;
  const [at, shows, holds] =
    axis === "x" ? [el.scrollLeft, el.clientWidth, el.scrollWidth] : [el.scrollTop, el.clientHeight, el.scrollHeight];
  const [startKey, endKey] = axis === "x" ? ["fadeStart", "fadeEnd"] : ["fadeTop", "fadeBottom"];
  const start = String(at > 1);
  const end = String(at + shows < holds - 1);
  if (el.dataset[startKey] === start && el.dataset[endKey] === end) return;
  return () => {
    if (el.dataset[startKey] !== start) el.dataset[startKey] = start;
    if (el.dataset[endKey] !== end) el.dataset[endKey] = end;
  };
}

/**
 * A column that scrolls on its own fades out at an edge only while there is more to scroll past it (no hard cut): sets
 * `data-fade-top` and `data-fade-bottom` on it from its scroll position, which its CSS turns into a mask (`ScrollArea`
 * and `[data-scrollfade]`, the sidebar's list, a new agent's card). A row that scrolls sideways (`axis: "x"`) gets
 * `data-fade-start` and `data-fade-end` (a new agent's band on a narrow phone). Checked on scroll, when it or its
 * children resize, when a child comes or goes, and when `deps` change (content that swaps without resizing them).
 * As it is drawn, and drawn again, it is first looked at with the frame's own layout (`watchSize`), before it is seen:
 * asked one by one, each made the page lay out again after the flags the one before it had written.
 */
export function useScrollEdges(
  ref: RefObject<HTMLElement | null>,
  deps: readonly unknown[] = [],
  axis: "x" | "y" = "y",
) {
  const drawn = useRef<{ el: HTMLElement; deps: readonly unknown[] } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `deps` are the caller's, each of them on the list
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const look = () => lookAtEdges(el, axis);
    const last = drawn.current;
    const swapped = last?.el === el && deps.some((dep, i) => !Object.is(dep, last.deps[i]));
    drawn.current = { el, deps };
    const watched = new Map<Element, () => void>();
    const watch = (node: Element) => {
      if (watched.has(node)) return;
      const stop = watchSize(node, look);
      if (stop) watched.set(node, stop);
    };
    const unwatch = (node: Element) => {
      watched.get(node)?.();
      watched.delete(node);
    };
    watch(el);
    // Other content in the same column: nothing may have resized. And with no ResizeObserver, nothing else looks.
    if (swapped || watched.size === 0) look()?.();
    for (const child of Array.from(el.children)) watch(child);

    // A row added or taken away changes how far it scrolls without resizing it or the rows it already had: the new
    // ones are watched too, the gone ones no longer.
    const mo =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver((records) => {
            for (const r of records) {
              for (const n of Array.from(r.addedNodes)) if (n.nodeType === 1) watch(n as Element);
              for (const n of Array.from(r.removedNodes)) if (n.nodeType === 1) unwatch(n as Element);
            }
            lookSoon(look);
          });
    mo?.observe(el, { childList: true });
    const onScroll = () => look()?.();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      for (const stop of watched.values()) stop();
      watched.clear();
      mo?.disconnect();
      el.removeEventListener("scroll", onScroll);
    };
  }, [ref, axis, ...deps]);
}
