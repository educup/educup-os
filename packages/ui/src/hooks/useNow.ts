import { useEffect, useState } from "react";

import { onSight, outOfSight } from "../sight";

type Reader = (now: number) => void;
// Clocks in one window share their cadence. Hidden WebViews may still run JS timers.
function makeClock(ms: number) {
  const readers = new Set<Reader>();
  let timer: ReturnType<typeof setInterval> | undefined;
  const tick = () => {
    if (outOfSight()) return;
    const now = Date.now();
    for (const read of readers) read(now);
  };
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
  };
  const sync = (refresh = false) => {
    if (outOfSight()) stop();
    else if (refresh || timer === undefined) {
      timer ??= setInterval(tick, ms);
      tick();
    }
  };
  // The clock may have jumped while a visibility event was missed. Refresh even if still running.
  const visibility = () => sync(true);
  const unsubscribe = onSight(() => sync());
  document.addEventListener("visibilitychange", visibility);
  sync();
  return {
    readers,
    dispose() {
      stop();
      unsubscribe();
      document.removeEventListener("visibilitychange", visibility);
    },
  };
}
const clocks = new Map<number, ReturnType<typeof makeClock>>();

/**
 * The time now, moving on every `every` ms (a countdown, the minutes a request has left); `false`: still. A
 * function picks the pace from the time it last read (a countdown repaints faster near its end). While the page is
 * hidden it doesn't move (nothing would be drawn), and it reads the time again once the page shows.
 */
export function useNow(every: number | false | ((now: number) => number | false)) {
  const [now, setNow] = useState(() => Date.now());
  const ms = typeof every === "function" ? every(now) : every;
  useEffect(() => {
    if (ms === false) return;
    const clock = clocks.get(ms) ?? makeClock(ms);
    clocks.set(ms, clock);
    clock.readers.add(setNow);
    if (!outOfSight()) setNow(Date.now());
    return () => {
      clock.readers.delete(setNow);
      if (!clock.readers.size) {
        clock.dispose();
        clocks.delete(ms);
      }
    };
  }, [ms]);
  return now;
}
