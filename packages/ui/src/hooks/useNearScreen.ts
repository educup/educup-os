import { type RefObject, useEffect, useState } from "react";

/** Comes near this far before it scrolls into view, so what it loads is there when it arrives. */
const NEAR = "600px 0px";

// All tiles in a document use the same margin. Drop the observer with its last target.
function createPool() {
  const targets = new Map<Element, Set<() => void>>();
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const listeners = targets.get(entry.target);
        if (listeners) for (const notify of listeners) notify();
      }
    },
    { rootMargin: NEAR },
  );
  return { targets, observer };
}
const pools = new WeakMap<Document, ReturnType<typeof createPool>>();
function watch(el: Element, notify: () => void) {
  const doc = el.ownerDocument;
  const pool = pools.get(doc) ?? createPool();
  pools.set(doc, pool);
  const { targets, observer } = pool;
  const listeners = targets.get(el) ?? new Set<() => void>();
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
      pools.delete(doc);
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
    if (!el || typeof IntersectionObserver === "undefined") return setNear(true);
    return watch(el, () => setNear(true));
  }, [ref, near]);
  return near;
}
