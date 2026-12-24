import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { CaptchaAttemptView } from "../api/types";
import {
  CAPTCHA_OPEN_MAX_MS,
  CAPTCHA_OUTCOME_MS,
  type CaptchaPlace,
  captchaSnapshot,
  subscribeCaptcha,
} from "./captcha";

/* What a card shows of the attempts `captcha.ts` hears: apart, so hearing them is all the first load carries. */

/** Ms left for this place on the card (≤ 0: gone). */
export const captchaShownFor = (p: CaptchaPlace, now = Date.now()) =>
  p.at + (p.phase === "solving" ? CAPTCHA_OPEN_MAX_MS : CAPTCHA_OUTCOME_MS) - now;

const PHASE_KEY = {
  solving: "browser.watch.captcha.solving",
  passed: "browser.watch.captcha.passed",
  needs_person: "browser.watch.captcha.needsPerson",
  cancelled: "browser.watch.captcha.cancelled",
  failed: "browser.watch.captcha.failed",
} as const;

/** The words for where an attempt stands: solving until its form goes, then the site's answer awaited. */
export const captchaPhaseKey = (at: Pick<CaptchaAttemptView, "phase" | "sent">) =>
  at.phase === "solving" && at.sent ? "browser.watch.captcha.sent" : PHASE_KEY[at.phase];

/**
 * Since when the agent's cursor shows it solving (`CaptchaPlace.at`): while the attempt is solving and its form hasn't
 * gone yet; null otherwise.
 */
export const captchaSolvingSince = (p: CaptchaPlace | null) => (p?.phase === "solving" && !p.sent ? p.at : null);

/** The attempts a card still shows (open, or ended lately); renders again when the next one stops showing. */
export function useCaptchaPlaces(): CaptchaPlace[] {
  const all = useSyncExternalStore(subscribeCaptcha, captchaSnapshot, captchaSnapshot);
  const [tick, setTick] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` is when to look again
  const shown = useMemo(() => all.filter((p) => captchaShownFor(p) > 0), [all, tick]);
  useEffect(() => {
    const next = Math.min(...shown.map((p) => captchaShownFor(p)));
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setTick((n) => n + 1), Math.max(0, next) + 50);
    return () => clearTimeout(timer);
  }, [shown]);
  return shown;
}

/**
 * The attempt a card shows: its run's, else (no `runId` at all: the computer's view) the agent's latest. Null once it
 * ended `CAPTCHA_OUTCOME_MS` ago; the hook renders again at that moment.
 */
export function useCaptchaFor(at: { runId?: string | null; agentId: string }): CaptchaPlace | null {
  const all = useSyncExternalStore(subscribeCaptcha, captchaSnapshot, captchaSnapshot);
  const place =
    at.runId !== undefined
      ? all.find((p) => p.runId === at.runId)
      : all
          .filter((p) => p.agentId === at.agentId)
          .reduce<CaptchaPlace | undefined>((a, b) => (a && a.at > b.at ? a : b), undefined);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!place) return;
    const left = captchaShownFor(place);
    if (left <= 0) return;
    const timer = setTimeout(() => tick((n) => n + 1), left + 50);
    return () => clearTimeout(timer);
  }, [place]);
  return place && captchaShownFor(place) > 0 ? place : null;
}
