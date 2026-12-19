import { focusManager, onlineManager } from "@tanstack/react-query";
import { useEffect, useState } from "react";

// GitHub responses may contain viewer-specific task names even on public repositories.
// They live only in mounted components, never in persisted query data. One foreground
// listener and one expiry sweep for the whole app, including Development.
type Reader = {
  orgId: string;
  key: string;
  refresh: (background?: boolean) => void;
  expires: number;
  discard: () => void;
};
const readers = new Set<Reader>();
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
    // Coming back revalidates in the background: what is still shown stays until GitHub answers. Losing focus or the
    // network still clears it in refresh.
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
  for (const r of readers) if (r.orgId === orgId && (!key || key === r.key)) r.refresh(background);
}
export function useGithubReader<T>(
  orgId: string,
  user: string | undefined,
  key: string,
  read: (current: () => boolean) => Promise<T | null>,
  near = true,
) {
  const id = JSON.stringify([orgId, user, key]);
  const [card, set] = useState<{ id: string; value: T } | null>(null);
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
      },
      refresh(background = false) {
        const mine = ++generation;
        reader.expires = Infinity;
        const active = focusManager.isFocused() && onlineManager.isOnline();
        // Leaving the window or the network hides private content at once (and drops any draft built on it).
        if (!background || !active) set(null);
        waiting.delete(reader);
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
          set(value && current() ? { id, value } : null);
          discardAt = until + 15000;
          reader.expires = Date.now() + 60000;
        });
        drain();
      },
    };
    const cleanup = watch(reader);
    reader.refresh(!near);
    return () => {
      generation++;
      cleanup();
    };
  }, [id, key, orgId, user, read, near]);
  return card?.id === id ? card.value : null;
}
