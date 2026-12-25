import { type RefObject, useEffect, useState } from "react";
import { onScreenNow, scrollerOf } from "../device";

/** Comes near this far (px) before it scrolls into view, so what it loads is there when it arrives. */
const NEAR = 600;

/**
 * Tells whether `el` is near what is on screen (within `room` px), now and each time that changes, until the returned
 * function is called. The room is around the list that scrolls it: around the window it counts for nothing, since the
 * list cuts its rows first, and `scrollMargin` counts for nothing in Chrome where the list is masked, as a
 * conversation's is.
 */
export function watchNear(el: Element, tell: (near: boolean) => void, room = NEAR): () => void {
  if (typeof IntersectionObserver !== "function") {
    tell(true);
    return () => {};
  }
  const list = scrollerOf(el, true);
  const io = new IntersectionObserver((entries) => tell(onScreenNow(entries) ?? true), {
    // The document's own box is empty (the app is fixed over it): nothing would ever be near it.
    root: list === document.scrollingElement ? null : list,
    rootMargin: `${room}px 0px`,
  });
  io.observe(el);
  return () => io.disconnect();
}

// All tiles of a list use the same margin. Drop the observer with its last target.
function createPool(el: Element) {
  const targets = new Map<Element, Set<(near: boolean) => void>>();
  const list = scrollerOf(el, true);
  const observer = new IntersectionObserver(
    (entries) => {
      for (const target of new Set(entries.map((e) => e.target)))
        if (onScreenNow(entries.filter((e) => e.target === target)) ?? true)
          for (const notify of targets.get(target) ?? []) notify(true);
    },
    { root: list === document.scrollingElement ? null : list, rootMargin: `${NEAR}px 0px` },
  );
  return { targets, observer };
}
const pools = new WeakMap<Element, ReturnType<typeof createPool>>();
/** `watchNear` for what only waits to come near, sharing one observer among all that one list scrolls. */
function watch(el: Element, notify: (near: boolean) => void) {
  if (typeof IntersectionObserver !== "function") return notify(true);
  const list = scrollerOf(el, true) ?? el.ownerDocument.documentElement;
  const pool = pools.get(list) ?? createPool(el);
  pools.set(list, pool);
  const { targets, observer } = pool;
  const listeners = targets.get(el) ?? new Set<(near: boolean) => void>();
  listeners.add(notify);
  if (!targets.has(el)) {
    targets.set(el, listeners);
    observer.observe(el);
  }
  return () => {
    listeners.delete(notify);
    if (listeners.size) return;
    targets.delete(el);
    if (targets.size) observer.unobserve(el);
    else {
      observer.disconnect();
      pools.delete(list);
    }
  };
}

/**
 * Whether `ref`'s element has come near the screen, once (it stays true): what a chat tile loads (a PDF's first page,
 * a video's first frame) waits for it, so a conversation with a hundred files costs nothing until scrolled to.
 * `skip`: true from the start (a viewer, already on screen).
 */
export function useNearScreen(ref: RefObject<Element | null>, skip = false): boolean {
  const [near, setNear] = useState(skip);
  useEffect(() => {
    if (near) return;
    const el = ref.current;
    if (!el) return setNear(true);
    return watch(el, setNear);
  }, [ref, near]);
  return near;
}
