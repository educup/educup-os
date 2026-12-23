import { useSyncExternalStore } from "react";

/** One clock for every "· 12 s" on screen: no two of them differ by a second. It runs while someone reads it. */
export const secondClock = (() => {
  let now = Date.now();
  let timer: ReturnType<typeof setInterval> | null = null;
  const subs = new Set<() => void>();
  return {
    subscribe(fn: () => void) {
      subs.add(fn);
      if (!timer) {
        now = Date.now();
        timer = setInterval(() => {
          now = Date.now();
          for (const f of subs) f();
        }, 1000);
      }
      return () => {
        subs.delete(fn);
        if (subs.size === 0 && timer) {
          clearInterval(timer);
          timer = null;
        }
      };
    },
    get: () => now,
    /** The time every running "· 12 s" shows; with none running, the time now. */
    now: () => (timer ? now : Date.now()),
  };
})();
const still = () => () => {};
/** The shared clock while `active` (else it holds still). */
export const useSecond = (active: boolean) =>
  useSyncExternalStore(active ? secondClock.subscribe : still, secondClock.get);
