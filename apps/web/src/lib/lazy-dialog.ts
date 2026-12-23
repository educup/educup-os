import { type ComponentProps, type ComponentType, createElement, lazy, useState } from "react";

const loaders = new Set<() => Promise<unknown>>();
const coming = new Set<Promise<unknown>>();
/** The code asked for and not here yet, until it is or doesn't come: what a test waits for before it looks at a screen. */
export const codeSettled = () => (coming.size > 0 ? Promise.allSettled(coming) : null);

const failures = new WeakSet<object>();
const failed = new Set<() => void>();
/** Whether this error is a part's file that didn't load (no connection, a deploy in between), not a part that broke. */
export const codeFailed = (error: unknown) => typeof error === "object" && error !== null && failures.has(error);
/** Lets every file that didn't load be asked for again the next time its part is drawn. */
export function askCodeAgain() {
  for (const renew of failed) renew();
  failed.clear();
}

/**
 * A dialog whose code comes when it first renders (React's `lazy`) or optionally during idle time for frequent dialogs.
 * Once its code is here it renders directly: a `lazy` still suspends on its first render even with its code loaded,
 * and React holds suspended content back for a moment before showing it.
 */
// biome-ignore lint/suspicious/noExplicitAny: the same bound as React's own `lazy`, any component's props
export function lazyDialog<T extends ComponentType<any>>(
  load: () => Promise<T>,
  preload: "idle" | "on-demand" = "on-demand",
) {
  let loaded: T | null = null;
  let loading: Promise<T> | null = null;
  const get = () => {
    loading ??= load().then(
      (component) => {
        loaded = component;
        return component;
      },
      (error: unknown) => {
        // A failed fetch (offline, a deploy in between): `askCodeAgain` lets it be tried again. React keeps a `lazy`'s
        // failure for good, so that takes a new one, and never by itself: drawing would ask again without end.
        loading = null;
        if (typeof error === "object" && error !== null) failures.add(error);
        failed.add(renew);
        throw error;
      },
    );
    const asked = loading;
    coming.add(asked);
    const settled = () => void coming.delete(asked);
    asked.then(settled, settled);
    return loading;
  };
  if (preload === "idle") loaders.add(get);
  const fresh = () => lazy(() => get().then((component) => ({ default: component })));
  let Lazy = fresh();
  const renew = () => {
    Lazy = fresh();
  };
  /**
   * Which of the two it is drawn with is chosen once for as long as it is open: its code may come while a page change is
   * being drawn, and `lazy` one time and the component itself the next are two different things to React, which would
   * start it over, with what was typed in it lost. A part of its own, so a boundary that draws it again after a failure
   * has it choose again.
   */
  function Kept(props: ComponentProps<T>) {
    "use no memo";
    const [Shown] = useState(() => (loaded ?? Lazy) as ComponentType<ComponentProps<T>>);
    return createElement(Shown, props);
  }
  function Dialog(props: ComponentProps<T>) {
    "use no memo";
    return createElement(Kept as ComponentType<ComponentProps<T>>, props);
  }
  // Its code alone, ahead of its first render (a page's section, asked for with the page).
  return Object.assign(Dialog, { preload: get });
}

/** How long after the workspace's first page dialog chunks begin preloading while idle. */
const PRELOAD_DELAY_MS = 4_000;
/** How many lazy dialog chunks to fetch per idle slice (avoids 48 concurrent fetches starving conversation switches). */
const PRELOAD_BATCH = 4;
const PRELOAD_GAP_MS = 350;

/**
 * Fetches only dialogs that opted in while the browser is idle, staggered in small batches so early
 * conversation switches never compete with dozens of modal chunks; a failure is left for the dialog's own open.
 */
export function preloadDialogs() {
  const { connection } = navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } };
  if (connection?.saveData || ["slow-2g", "2g", "3g"].includes(connection?.effectiveType ?? "")) return;
  let cancelled = false;
  let timer = 0;
  let idleId = 0;
  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  const queue = [...loaders];
  let at = 0;

  const nextSlice = () => {
    if (cancelled || at >= queue.length) return;
    const end = Math.min(at + PRELOAD_BATCH, queue.length);
    for (; at < end; at++) void queue[at]?.().catch(() => undefined);
    if (at < queue.length) {
      timer = window.setTimeout(scheduleIdle, PRELOAD_GAP_MS);
    }
  };

  const scheduleIdle = () => {
    if (cancelled || at >= queue.length) return;
    if (typeof w.requestIdleCallback === "function") {
      idleId = w.requestIdleCallback(nextSlice, { timeout: PRELOAD_DELAY_MS });
    } else {
      nextSlice();
    }
  };

  timer = window.setTimeout(scheduleIdle, PRELOAD_DELAY_MS);
  return () => {
    cancelled = true;
    window.clearTimeout(timer);
    if (idleId && typeof w.cancelIdleCallback === "function") w.cancelIdleCallback(idleId);
  };
}
