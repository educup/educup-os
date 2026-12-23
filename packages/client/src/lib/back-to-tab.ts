import type { Query, QueryClient } from "@tanstack/react-query";

let sleeping: () => boolean = () => false;

/**
 * Tells the lists that read as the tab is looked at again (`readsBackToTab`) whether the live connection was found dead
 * from a sleep: its replacement reads them all as it opens (`catchUpShown`). Returns the stop.
 */
export function followSleep(asleep: () => boolean): () => void {
  sleeping = asleep;
  return () => {
    if (sleeping === asleep) sleeping = () => false;
  };
}

/**
 * React Query's `refetchOnWindowFocus` of the lists of who and where. Back to a tab, what went stale is read at once:
 * the socket may have stayed up while events never reached it, so no reconnect would catch it up. Not after a sleep that
 * killed the socket: the reconnect a moment later reads them, and asked twice they only stood in the way of what was
 * said meanwhile.
 */
export const readsBackToTab = () => !sleeping();

/** Reads them after all: the connection didn't come back. */
export function readBackToTab(qc: QueryClient) {
  const waits = (q: Query) => q.observers.some((o) => o.options.refetchOnWindowFocus === readsBackToTab);
  return qc.refetchQueries({ type: "active", stale: true, predicate: waits }, { cancelRefetch: false });
}
