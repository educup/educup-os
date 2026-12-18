import { onSight, outOfSight } from "@agenteschat/ui";
import { useSyncExternalStore } from "react";

const active = () => document.visibilityState === "visible" && document.hasFocus();

function subscribe(changed: () => void) {
  window.addEventListener("focus", changed);
  window.addEventListener("blur", changed);
  document.addEventListener("visibilitychange", changed);
  return () => {
    window.removeEventListener("focus", changed);
    window.removeEventListener("blur", changed);
    document.removeEventListener("visibilitychange", changed);
  };
}

/** The person is on this tab now: it shows, and its window has the focus. */
export const useWindowActive = () => useSyncExternalStore(subscribe, active);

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
