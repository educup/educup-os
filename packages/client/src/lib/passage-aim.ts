import { useSyncExternalStore } from "react";

/**
 * A quoted passage on the way to its original: pressing the quote says which words to light (`aimPassage`) and goes to
 * the message as a reply's quote does, by whatever road (in place, a thread, a page read from the server). Whatever
 * shows the message there takes the aim (`takeAim`) and lights them.
 */

/** How long an aim waits for its message: a page read on a slow line, never a visit to it much later. */
const AIM_MS = 30_000;
let aim: { messageId: string; text: string; at: number } | null = null;

export function aimPassage(messageId: string, text: string) {
  aim = { messageId, text, at: Date.now() };
}

/** The passage aimed at in this message, once; going to any other message forgets it. */
export function takeAim(messageId: string): string | null {
  const held = aim;
  aim = null;
  return held?.messageId === messageId && Date.now() - held.at < AIM_MS ? held.text : null;
}

const gone = new Set<string>();
const listeners = new Set<() => void>();

/** The original can't be read any more: its quotes stop leading to it. False when no passage was going there. */
export function losePassage(messageId: string): boolean {
  if (takeAim(messageId) === null) return false;
  gone.add(messageId);
  for (const l of listeners) l();
  return true;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function usePassageGone(messageId: string | null): boolean {
  const read = () => messageId !== null && gone.has(messageId);
  return useSyncExternalStore(subscribe, read, read);
}
