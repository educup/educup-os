import { useCallback, useSyncExternalStore } from "react";
import type { Message } from "../api/types";
import { draftKeyOf } from "./composer-drafts";

/**
 * The message a conversation's composer answers ("Replying to Ada"), kept beside its unsent words by person and
 * conversation while the app runs: switching conversations and coming back finds both, so a draft never goes out as a
 * plain message. Not written to storage, as its waiting files: a reload keeps the words alone.
 */
const kept = new Map<string, Message>();
const listeners = new Map<string, Set<() => void>>();

export const replyDraftKey = (userId: string, channelId: string, threadId?: string | null) =>
  `${userId}:${draftKeyOf(channelId, threadId)}`;

/** Sets (or, null, drops) what the conversation's next message answers, whether or not its composer is on screen. */
export function setReplyDraft(key: string, message: Message | null) {
  if ((kept.get(key) ?? null) === message) return;
  if (message) kept.set(key, message);
  else kept.delete(key);
  for (const l of listeners.get(key) ?? []) l();
}

/** Forgets every one of them (signing out, tests). */
export function forgetReplyDrafts() {
  for (const key of [...kept.keys()]) setReplyDraft(key, null);
}

export function useReplyDraft(key: string) {
  const subscribe = useCallback(
    (changed: () => void) => {
      const set = listeners.get(key) ?? new Set();
      listeners.set(key, set.add(changed));
      return () => {
        set.delete(changed);
        if (set.size === 0) listeners.delete(key);
      };
    },
    [key],
  );
  const read = useCallback(() => kept.get(key) ?? null, [key]);
  const message = useSyncExternalStore(subscribe, read, read);
  const set = useCallback((next: Message | null) => setReplyDraft(key, next), [key]);
  return [message, set] as const;
}
