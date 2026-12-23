import { useEffect, useState, useSyncExternalStore } from "react";

/**
 * Waits before asking again for a site's icon that didn't load. The server answers 404 while it is still fetching an
 * icon it never had (a login just saved for a new site), so a second and third ask show it without a reload. Past these,
 * the site keeps its letter or globe until the app reloads.
 */
export const SITE_ICON_RETRY_MS = [2_000, 6_000];

/** Per registrable domain: loads that failed, and the time before which none is tried again (Infinity: never). */
const misses = new Map<string, { count: number; until: number }>();
const readers = new Set<() => void>();
const subscribe = (reader: () => void) => {
  readers.add(reader);
  return () => void readers.delete(reader);
};

/** A load of `domain`'s icon failed. Every tile of one site fails on the same ask, so a miss counts once per wait. */
export function siteIconMissed(domain: string, now = Date.now()): void {
  const m = misses.get(domain);
  if (m && now < m.until) return;
  const count = (m?.count ?? 0) + 1;
  misses.set(domain, { count, until: now + (SITE_ICON_RETRY_MS[count - 1] ?? Number.POSITIVE_INFINITY) });
  for (const reader of [...readers]) reader();
}

/** When `domain`'s icon may be asked again: a past time (0 included) means now. */
export const siteIconRetryAt = (domain: string) => misses.get(domain)?.until ?? 0;

/**
 * For a site icon tile: `waiting` while the icon must not be asked (show the letter or globe, never a broken picture),
 * re-rendering when the next ask is due; `missed` for the picture's error event.
 */
export function useSiteIconRetry(domain: string | null) {
  const [, rerender] = useState(0);
  // A store's answer, never a plain call: the build keeps what a call answered for as long as `domain` is the same.
  const at = useSyncExternalStore(subscribe, () => (domain ? siteIconRetryAt(domain) : 0));
  const waiting = at > Date.now();
  useEffect(() => {
    if (!waiting || at === Number.POSITIVE_INFINITY) return;
    const timer = setTimeout(() => rerender((n) => n + 1), at - Date.now());
    return () => clearTimeout(timer);
  }, [at, waiting]);
  return {
    waiting,
    missed: () => {
      if (domain) siteIconMissed(domain);
    },
  };
}
