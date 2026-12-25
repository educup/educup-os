import type { CaptchaAttemptView } from "../api/types";

/**
 * An agent's automatic verification (`browser_solve`), as its conversation heard it (`browser.captcha.updated`). Its run
 * waits meanwhile and has no live block, so this is what keeps the run's browser card in the conversation. Shared by
 * the web and the phone app.
 */
export interface CaptchaPlace extends CaptchaAttemptView {
  channelId: string;
  threadId: string | null;
  /** When this device heard its latest phase. */
  at: number;
}

/** How long an ended attempt's outcome stays on the card: the run goes on meanwhile. */
export const CAPTCHA_OUTCOME_MS = 30_000;
/** An attempt ends by its deadline (105 s on the server): one still solving after this, its end went unheard. */
export const CAPTCHA_OPEN_MAX_MS = 180_000;

let places = new Map<string, CaptchaPlace>();
let snapshot: CaptchaPlace[] = [];
const listeners = new Set<() => void>();

function changed() {
  snapshot = [...places.values()];
  for (const l of listeners) l();
}

/** From a `browser.captcha.updated` event: keyed by run, as a fallback attempt replaces the one before it. */
export function noteCaptchaAttempt(
  event: { channelId: string; threadId: string | null; captcha: CaptchaAttemptView },
  now = Date.now(),
) {
  const { captcha } = event;
  const old = places.get(captcha.runId);
  // An end heard before its own start (events of two replicas): the end stands; so does a sent form before its start.
  if (
    old?.attemptId === captcha.attemptId &&
    captcha.phase === "solving" &&
    (old.phase !== "solving" || (old.sent && !captcha.sent))
  )
    return;
  // The run's place as first heard: a run sealed into a confidential thread mid-run says its main timeline at the end.
  places = new Map(places).set(captcha.runId, {
    ...captcha,
    channelId: old?.channelId ?? event.channelId,
    threadId: old ? old.threadId : event.threadId,
    at: now,
  });
  changed();
}

/**
 * From a `run.finished` event: a run that ended (done, failed, stopped) lets go of the outcome its attempt left, so the
 * run's closed trail takes over at its reply. A run that only waits keeps it, and so does an attempt still solving.
 */
export function noteCaptchaRunFinished({ runId, status }: { runId: string; status: string }) {
  if (status !== "done" && status !== "failed" && status !== "canceled") return;
  const place = places.get(runId);
  if (!place || place.phase === "solving") return;
  places = new Map(places);
  places.delete(runId);
  changed();
}

/** Tests: start empty. */
export function resetCaptchaAttempts() {
  places = new Map();
  changed();
}

export const subscribeCaptcha = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
export const captchaSnapshot = () => snapshot;
