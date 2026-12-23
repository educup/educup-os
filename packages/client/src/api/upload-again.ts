import { sendWaits } from "../lib/errors";
import type { UploadOptions } from "./http";

/** Between tries, unless the device says first that it is back online. */
const RETRY_MS = [3_000, 10_000, 30_000];
/** With nothing more sent for this long the connection holding it is dead: the browser may take minutes to say so. */
export const UPLOAD_STALLED_MS = 60_000;
/** The same once all of it went: the server keeps a large file and draws its small copies before it answers. */
const ANSWER_MS = 180_000;

/** Until the device is back online, or a while passed. */
function untilBack(attempt: number, signal?: AbortSignal): Promise<void> {
  return new Promise((done) => {
    type Events = Partial<Record<"addEventListener" | "removeEventListener", (type: string, run: () => void) => void>>;
    const { window: page } = globalThis as unknown as { window?: Events };
    const events = page ?? (globalThis as unknown as Events);
    const finish = () => {
      clearTimeout(timer);
      events.removeEventListener?.("online", finish);
      signal?.removeEventListener("abort", finish);
      done();
    };
    const timer = setTimeout(finish, RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]);
    events.addEventListener?.("online", finish);
    signal?.addEventListener("abort", finish);
  });
}

export interface UploadAgainOptions {
  signal?: AbortSignal;
  onProgress?: (sent: number) => void;
  /** No answer came: it waits for the connection (true), then goes again from its start (false). */
  onWaiting?: (waiting: boolean) => void;
  /** Between tries (tests). */
  wait?: (attempt: number, signal?: AbortSignal) => Promise<void>;
  stalledMs?: number;
}

/**
 * Sends a file until the server answers, whatever it says: a connection lost halfway waits and goes again, where it
 * would have been a file that failed, to be picked again. `send` must send it as the same one each time (the same `id`),
 * so an upload that landed and lost only its answer is there once. What the server refuses, and `signal`, end it.
 */
export async function uploadUntilAnswered<T>(
  send: (upload: UploadOptions) => Promise<T>,
  { signal, onProgress, onWaiting, wait = untilBack, stalledMs = UPLOAD_STALLED_MS }: UploadAgainOptions = {},
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    const go = new AbortController();
    const stop = () => go.abort();
    signal?.addEventListener("abort", stop, { once: true });
    let stalled = false;
    const give = () => {
      stalled = true;
      go.abort();
    };
    let timer = setTimeout(give, stalledMs);
    let most = -1;
    try {
      return await send({
        signal: go.signal,
        onProgress: (sent) => {
          if (sent > most) {
            most = sent;
            clearTimeout(timer);
            timer = setTimeout(give, sent >= 1 ? Math.max(ANSWER_MS, stalledMs) : stalledMs);
          }
          onProgress?.(sent);
        },
      });
    } catch (error) {
      if (signal?.aborted || !(stalled || sendWaits(error))) throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    }
    onWaiting?.(true);
    await wait(attempt, signal);
    signal?.throwIfAborted();
    onWaiting?.(false);
  }
}
