import type { RealtimeConnection } from "../realtime/connection";

/**
 * One active-run snapshot after subscribe normally covers both opening and catching up.
 * If the socket is slow or already subscribed elsewhere, keep HTTP usable independently.
 * A late confirmation still needs its own snapshot: the earlier one cannot cover the gap.
 */
export function watchChannelSync(
  connection: Pick<RealtimeConnection, "onReconnect" | "onSubscribed"> | null | undefined,
  channelId: string,
  snapshot: (since?: number) => void,
  confirmed: () => void,
) {
  if (!connection) {
    snapshot();
    return () => {};
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fallback = () => {
    clearTimeout(timer);
    // A live event received during the grace period takes precedence over the fallback.
    // Reconciliation uses a strict > comparison. Include events in the very same clock tick.
    const since = Date.now() - 1;
    timer = setTimeout(() => snapshot(since), 200);
  };
  fallback();
  const offReconnect = connection.onReconnect(fallback);
  const offSubscribed = connection.onSubscribed((id) => {
    if (id !== channelId) return;
    clearTimeout(timer);
    snapshot();
    confirmed();
  });
  return () => {
    clearTimeout(timer);
    offReconnect();
    offSubscribed();
  };
}
