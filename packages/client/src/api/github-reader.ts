import { focusManager, onlineManager } from "@tanstack/react-query";
import { useEffect, useState } from "react";

// GitHub responses may contain viewer-specific task names even on public repositories.
// They live only in mounted components, never in persisted query data. One foreground
// listener and one expiry sweep for the whole app, including Development.
type Reader = {
  orgId: string;
  key: string;
  refresh: (background?: boolean, explicit?: boolean) => void;
  expires: number;
  discard: () => void;
};
const readers = new Set<Reader>();
/**
 * How long an explicit count stays on screen. A person reads it, picks the rest and confirms: it must not vanish under
 * them while the organization's other GitHub activity, a focus change or the expiry sweep goes by.
 */
const HELD_FOR = 10 * 60_000;
// One queued request per mounted reader. Bursts and invalidations replace obsolete
// work instead of competing with navigation or using a per-message polling timer.
const waiting = new Map<Reader, () => Promise<void>>();
let activeReads = 0;
function drain() {
  while (activeReads < 6 && waiting.size) {
    const next = waiting.entries().next().value;
    if (!next) break;
    waiting.delete(next[0]);
    activeReads++;
    void next[1]().finally(() => {
      activeReads--;
      drain();
    });
  }
}
let stop: (() => void) | undefined;
function watch(reader: Reader) {
  readers.add(reader);
  if (!stop) {
    // Resume without discarding drafts still within the last verified read window.
    const wake = () => {
      for (const r of readers) r.refresh(true);
    };
    const focus = focusManager.subscribe(wake);
    const online = onlineManager.subscribe(wake);
    const sweep = setInterval(() => {
      const now = Date.now();
      for (const r of readers) {
        r.discard();
        if (r.expires <= now) r.refresh(true);
      }
    }, 15000);
    stop = () => {
      focus();
      online();
      clearInterval(sweep);
      stop = undefined;
    };
  }
  return () => {
    waiting.delete(reader);
    readers.delete(reader);
    if (!readers.size) stop?.();
  };
}
export function refreshGithubCards(orgId: string, key?: string, background = false) {
  for (const r of readers) if (r.orgId === orgId && (!key || key === r.key)) r.refresh(background, key !== undefined);
}
export function useGithubReader<T>(
  orgId: string,
  user: string | undefined,
  key: string,
  read: (current: () => boolean) => Promise<T | null>,
  near = true,
  onInvalidate?: () => void,
) {
  return useGithubRead(orgId, user, key, read, near, onInvalidate).value;
}
/**
 * The reader with whether it has answered: `settled` is false while the first read (or one a person asked for) is on
 * its way, so a screen says "loading" instead of "nothing there". An empty key has nothing to read and is settled.
 */
export function useGithubRead<T>(
  orgId: string,
  user: string | undefined,
  key: string,
  read: (current: () => boolean) => Promise<T | null>,
  near = true,
  // Full-project counts are explicit actions: never another scan on focus, a broadcast or the expiry sweep, and the
  // last one held for HELD_FOR. A foreground invalidation (access revoked, an audience changed) still clears it.
  onInvalidate?: () => void,
) {
  const id = JSON.stringify([orgId, user, key]);
  // null: not answered (or dropped). `value: null`: answered, nothing there.
  const [card, set] = useState<{ id: string; value: T | null } | null>(null);
  useEffect(() => {
    if (!orgId || !user || !key) {
      set(null);
      return;
    }
    let generation = 0;
    // A queued or stalled refresh must not extend the lifetime of the last successful read.
    let discardAt = Infinity;
    const reader: Reader = {
      orgId,
      key,
      expires: Infinity,
      discard() {
        if (Date.now() < discardAt) return;
        discardAt = Infinity;
        set(null);
        onInvalidate?.();
      },
      refresh(background = false, explicit = false) {
        const mine = ++generation;
        reader.expires = Infinity;
        const active = focusManager.isFocused() && onlineManager.isOnline();
        if (onInvalidate && background) return;
        if (!background || !onlineManager.isOnline() || Date.now() >= discardAt) set(null);
        waiting.delete(reader);
        if (onInvalidate && (!explicit || !active)) {
          set(null);
          discardAt = Infinity;
          onInvalidate();
          return;
        }
        if (!active || !near) {
          if (!near && active && background) discardAt = Math.min(discardAt, Date.now() + 60000);
          return;
        }
        waiting.set(reader, async () => {
          if (mine !== generation) return;
          const until = Date.now() + 60000;
          const current = () => mine === generation && Date.now() < until;
          const value = await read(current).catch(() => null);
          if (mine !== generation) return;
          set({ id, value: value && current() ? value : null });
          discardAt = onInvalidate ? Date.now() + HELD_FOR : until + 15000;
          reader.expires = Date.now() + 60000;
        });
        drain();
      },
    };
    const cleanup = watch(reader);
    reader.refresh(!near, true);
    return () => {
      generation++;
      cleanup();
    };
  }, [id, key, orgId, user, read, near, onInvalidate]);
  const answered = card?.id === id;
  return { value: answered ? card.value : null, settled: !key || answered };
}
