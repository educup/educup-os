import type { Routine } from "../api/types";

/**
 * Milliseconds until the earliest reset among routines waiting on a limit, so the list is read again then; a reset
 * already past (its run picks up within a minute or two) is read again every 30 s. False: nothing to wait for.
 */
export function usagePauseRefetchMs(
  list: readonly Pick<Routine, "state" | "usagePause">[] | undefined,
  now = Date.now(),
) {
  const resets = (list ?? [])
    .map((r) => (r.state === "usage_paused" && r.usagePause?.resetsAt ? Date.parse(r.usagePause.resetsAt) : Number.NaN))
    .filter((at) => Number.isFinite(at));
  if (resets.length === 0) return false as const;
  const next = Math.min(...resets) - now;
  return next > 0 ? next + 1000 : 30_000;
}
