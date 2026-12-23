import { type Database, outsideTransaction } from "@agenteschat/db";

/**
 * The longest the locks a request was decided under are held while it is out: under what the database gives a
 * transaction that sends nothing (`DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS`, 60 s), which ends it with an error.
 */
export const DISPATCH_HELD_MS = 45_000;

/**
 * A request decided at its dispatch (ADR 0283 R3/R6): `decide` reads under the locks that keep its answer true, throwing
 * to refuse, and `send` starts under them. They are held until it ends or, a long one (a recording transcribed, a large
 * push), for `DISPATCH_HELD_MS`: what goes was decided and is on its way, and the request goes on without them. Held to
 * its end, the database cut the transaction off at a minute, and the caller was told that what had been sent (an email,
 * a push) had failed. `send` uses `decide`'s transaction for nothing: it may outlive it.
 */
export async function dispatchHeld<T>(
  db: Database,
  decide: (tx: Parameters<Parameters<Database["transaction"]>[0]>[0]) => Promise<void>,
  send: () => Promise<T>,
  heldMs = DISPATCH_HELD_MS,
): Promise<T> {
  let out: Promise<T> | undefined;
  await db.transaction(async (tx) => {
    await decide(tx);
    const sent = outsideTransaction(send);
    out = sent;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Its failure is the caller's to hear, below: nothing was written here to undo.
    await Promise.race([
      sent.catch(() => undefined),
      new Promise((resolve) => {
        timer = setTimeout(resolve, heldMs);
      }),
    ]);
    clearTimeout(timer);
  });
  return out as Promise<T>;
}
