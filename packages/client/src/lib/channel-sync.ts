import type { RealtimeConnection } from "../realtime/connection";

/**
 * One active-run snapshot after subscribe normally covers both opening and catching up.
 * If the socket is slow or already subscribed elsewhere, keep HTTP usable independently.
 * A late confirmation still needs its own snapshot: the earlier one cannot cover the gap. None is needed when the server
 * says the channel was quiet and `upToDate` says that what the screen holds was asked for within that time: `confirmed`
 * is then told that nothing was missed. Never after the socket had gone: quiet leaves out what nobody says in words (a
 * reaction taken back, who read what), which a moment between a page's read and its events hides less than a loss does. It also hears when the socket last came back, if it had gone: what happened
 * meanwhile may be of any message on screen, not of the latest alone (`catchUpChannel`'s `reconnectedAt`).
 */
export function watchChannelSync(
  connection: Pick<RealtimeConnection, "onReconnect" | "onSubscribed"> | null | undefined,
  channelId: string,
  snapshot: (since?: number) => void,
  confirmed: (missedNothing: boolean, reconnectedAt?: number) => void,
  upToDate: () => boolean = () => false,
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
  let reconnectedAt: number | undefined;
  const offReconnect = connection.onReconnect(() => {
    reconnectedAt = Date.now();
    fallback();
  });
  const offSubscribed = connection.onSubscribed((id, quiet) => {
    if (id !== channelId) return;
    clearTimeout(timer);
    const missedNothing = quiet && reconnectedAt === undefined && upToDate();
    if (!missedNothing) snapshot();
    confirmed(missedNothing, reconnectedAt);
    reconnectedAt = undefined;
  });
  return () => {
    clearTimeout(timer);
    offReconnect();
    offSubscribed();
  };
}
