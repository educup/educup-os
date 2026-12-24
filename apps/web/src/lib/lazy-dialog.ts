import { ErrorBoundary } from "@agenteschat/client/lib/error-boundary";
import { type ComponentProps, type ComponentType, createElement, lazy, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/lib/toast";
import { quietly } from "./quiet-styles";

type Load = () => Promise<unknown>;
const loaders = new Set<Load>();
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

/** How what opens over a page is closed by whoever opened it. */
interface Closable {
  open?: unknown;
  onClose?: unknown;
  onOpenChange?: unknown;
}

/**
 * In place of a dialog whose file didn't load: it closes with a word about it, the page under it as it was, and the
 * next press asks for the file again.
 */
function NotOpened({ dialog, again }: { dialog: Closable; again: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const { open } = dialog;
  const close = useRef(() => {});
  close.current = () => {
    toast.show(t("common.loadFailed"), "error");
    askCodeAgain();
    if (typeof dialog.onOpenChange === "function") dialog.onOpenChange(false);
    else if (typeof dialog.onClose === "function") dialog.onClose();
  };
  useEffect(() => close.current(), []);
  // One that stays mounted while closed: opened again, it is drawn again.
  const closed = useRef(false);
  useEffect(() => {
    if (open === false) closed.current = true;
    else if (closed.current) again();
  }, [open, again]);
  return null;
}

/**
 * A dialog whose code comes when it first renders (React's `lazy`) or optionally during idle time for frequent dialogs.
 * Once its code is here it renders directly: a `lazy` still suspends on its first render even with its code loaded,
 * and React holds suspended content back for a moment before showing it.
 *
 * One that can be closed (`onClose`, `onOpenChange`) and whose file doesn't load closes with a notice (`NotOpened`);
 * anything else leaves it to whoever drew it (`PagePart`).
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
  /** Its stylesheets, kept off while it came ahead of time, turned on. */
  let show: (() => void) | null = null;
  if (preload === "idle")
    loaders.add(() => {
      if (loading) return loading;
      const ahead = quietly(get);
      show = ahead.show;
      return ahead.asked;
    });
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
    // Before its elements are in the page: what it measures as it opens is measured with its styles.
    show?.();
    show = null;
    const shown = createElement(Kept as ComponentType<ComponentProps<T>>, props);
    const dialog = props as Closable;
    if (typeof dialog.onOpenChange !== "function" && typeof dialog.onClose !== "function") return shown;
    return createElement(
      ErrorBoundary,
      {
        fallback: (error, again) => {
          if (!codeFailed(error)) throw error;
          return createElement(NotOpened, { dialog, again });
        },
      },
      shown,
    );
  }
  // Its code alone, ahead of its first render: a page's section asked for with the page, or what must draw it in the
  // very frame it opens (a view transition's last picture), which waits for it.
  return Object.assign(Dialog, { load: get });
}

/** Quiet time after the workspace mounts or the person last interacted with it. */
const PRELOAD_DELAY_MS = 4_000;
/** How many chunks to fetch per idle slice (avoids 48 concurrent fetches starving conversation switches). */
const PRELOAD_BATCH = 4;
const PRELOAD_GAP_MS = 350;

/**
 * Fetches only dialogs that opted in while the browser is idle, staggered in small batches so early
 * conversation switches never compete with dozens of modal chunks; a failure is left for the dialog's own open.
 */
export function preloadDialogs() {
  const { connection } = navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } };
  if (connection?.saveData || ["slow-2g", "2g", "3g"].includes(connection?.effectiveType ?? "")) return;
  return preloadQuietly([...loaders]);
}

/** Fetches `queue` a few at a time, only while nobody types, scrolls or navigates. Returns its stop. */
export function preloadQuietly(queue: readonly Load[]) {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let idleId: number | undefined;
  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  let at = 0;

  // An import can attach a stylesheet and force WebKit to lay out the conversation on the next key.
  // Idle callbacks can fire between keystrokes. Check the quiet period when a batch actually starts.
  const activity = ["focusin", "input", "keydown", "pointerdown", "click", "scroll"];
  let quietAt = 0;
  const postpone = () => {
    quietAt = performance.now() + PRELOAD_DELAY_MS;
  };
  const stop = () => {
    if (cancelled) return;
    cancelled = true;
    clearTimeout(timer);
    if (idleId !== undefined) w.cancelIdleCallback?.(idleId);
    for (const type of activity) window.removeEventListener(type, postpone, true);
  };

  const nextSlice = () => {
    idleId = undefined;
    if (cancelled) return;
    const remaining = quietAt - performance.now();
    if (remaining > 0) {
      timer = setTimeout(scheduleIdle, Math.ceil(remaining));
      return;
    }
    // Offline every one of them would fail: they wait for the connection.
    if (navigator.onLine === false) {
      timer = setTimeout(scheduleIdle, PRELOAD_DELAY_MS);
      return;
    }
    const end = Math.min(at + PRELOAD_BATCH, queue.length);
    for (; at < end; at++) void queue[at]?.().catch(() => undefined);
    if (at < queue.length) {
      timer = setTimeout(scheduleIdle, PRELOAD_GAP_MS);
    } else {
      stop();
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

  if (queue.length) {
    for (const type of activity) window.addEventListener(type, postpone, { capture: true, passive: true });
    timer = setTimeout(scheduleIdle, PRELOAD_DELAY_MS);
  }
  return stop;
}
