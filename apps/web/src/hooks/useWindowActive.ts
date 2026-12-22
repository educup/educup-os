import { onSight, outOfSight } from "@agenteschat/ui";
import { useSyncExternalStore } from "react";

const INACTIVE = "data-window-inactive";

/**
 * The person is on this window now. Showing is not enough to have read what came: a window behind another one, one of
 * the Windows app in the tray and any window behind the lock screen all say they are "visible". Nor is the page's own
 * focus on Windows: WebView2 says it has it in a window that opened behind another or was minimized without ever coming
 * forward, so there the app says it too (`data-window-inactive`, title_bar.rs).
 */
export const windowActive = () =>
  document.visibilityState === "visible" &&
  document.hasFocus() &&
  !document.documentElement.hasAttribute(INACTIVE) &&
  !outOfSight();

export function subscribeWindow(changed: () => void) {
  window.addEventListener("focus", changed);
  window.addEventListener("blur", changed);
  document.addEventListener("visibilitychange", changed);
  const offSight = onSight(changed);
  const told = new MutationObserver(changed);
  told.observe(document.documentElement, { attributes: true, attributeFilter: [INACTIVE] });
  return () => {
    offSight();
    told.disconnect();
    window.removeEventListener("focus", changed);
    window.removeEventListener("blur", changed);
    document.removeEventListener("visibilitychange", changed);
  };
}

/** The person is on this tab now: it shows, and its window has the focus. */
export const useWindowActive = () => useSyncExternalStore(subscribeWindow, windowActive);

export const pageShown = () => document.visibilityState !== "hidden" && !outOfSight();

const subscribers = new Set<() => void>();
let off: (() => void) | undefined;
function notify() {
  for (const changed of subscribers) changed();
}
export function subscribePage(changed: () => void) {
  if (!subscribers.size) {
    off = onSight(notify);
    document.addEventListener("visibilitychange", notify);
  }
  subscribers.add(changed);
  return () => {
    subscribers.delete(changed);
    if (!subscribers.size) {
      off?.();
      off = undefined;
      document.removeEventListener("visibilitychange", notify);
    }
  };
}

/** This tab shows (focused or not): a hidden tab keeps no stream of a screen open (ADR 0058 §7). */
export const usePageVisible = () => useSyncExternalStore(subscribePage, pageShown);
