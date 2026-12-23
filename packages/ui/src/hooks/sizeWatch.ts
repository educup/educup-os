import { flushSync } from "react-dom";

/**
 * Reads what it needs of the page and answers what to change, or nothing. Reading and changing apart lets every watcher
 * read before any of them changes the page: one layout for all of them, never one each.
 */
export type Look = () => (() => void) | undefined;

const looks = new Map<Element, Set<Look>>();
let shared: ResizeObserver | null = null;
let sharedCtor: typeof ResizeObserver | null = null;

/** Every look reads, then what they answered changes the page, drawn in this same frame. */
function pass(batch: Iterable<Look>) {
  const changes: (() => void)[] = [];
  for (const look of batch) {
    const change = look();
    if (change) changes.push(change);
  }
  if (changes.length === 0) return;
  flushSync(() => {
    for (const change of changes) change();
  });
}

function observer(): ResizeObserver | null {
  if (typeof ResizeObserver === "undefined") return null;
  // A test puts its own in place of the browser's: what is watched moves to it.
  if (shared && sharedCtor === ResizeObserver) return shared;
  shared?.disconnect();
  sharedCtor = ResizeObserver;
  shared = new ResizeObserver((entries) => {
    const batch = new Set<Look>();
    const sets = entries?.length ? entries.map((entry) => looks.get(entry.target)) : looks.values();
    for (const set of sets) for (const look of set ?? []) batch.add(look);
    pass(batch);
  });
  for (const el of looks.keys()) shared.observe(el);
  return shared;
}

/**
 * Calls `look` each time `el` changes size, and once for the size it has now: after the frame's own layout and before
 * it is drawn, so what `look` reads is ready and costs no layout of its own. Hidden, it isn't called until it shows.
 * Answers how to stop, or null in a DOM with no ResizeObserver.
 */
export function watchSize(el: Element, look: Look): (() => void) | null {
  const ro = observer();
  if (!ro) return null;
  const set = looks.get(el) ?? new Set<Look>();
  // Observed already, it is observed anew: its size now is told again, to this look too (Chromium drops a second
  // `observe` of the same element).
  if (set.size > 0) ro.unobserve(el);
  looks.set(el, set);
  set.add(look);
  ro.observe(el);
  return () => {
    set.delete(look);
    if (set.size > 0 || looks.get(el) !== set) return;
    looks.delete(el);
    shared?.unobserve(el);
  };
}

/** `look` once, with the frame's own layout: what a part shown again checks, instead of asking for a layout first. */
export function lookOnce(el: Element, look: Look): (() => void) | null {
  let done = false;
  return watchSize(el, () => {
    if (done) return;
    done = true;
    return look();
  });
}

const soon = new Set<Look>();

/** `look` before the next frame, in one pass with everything else that asked. */
export function lookSoon(look: Look): void {
  if (soon.size === 0)
    queueMicrotask(() => {
      const batch = [...soon];
      soon.clear();
      pass(batch);
    });
  soon.add(look);
}
