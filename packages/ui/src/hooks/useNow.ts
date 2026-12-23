import { useEffect, useState } from "react";

import { onSight, outOfSight } from "../sight";
import { useLatest } from "./useLatest";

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
 *
 * `says`: the words the reader makes of the time ("2 min ago"), all of them. A tick that leaves them as they are then
 * draws nothing, and the time stays the one they were drawn at.
 */
export function useNow(every: number | false | ((now: number) => number | false), says?: (now: number) => string) {
  const [now, setNow] = useState(() => Date.now());
  const ms = typeof every === "function" ? every(now) : every;
  const drawn = useLatest({ now, says });
  useEffect(() => {
    if (ms === false) return;
    const read = (time: number) => {
      const { now: last, says: words } = drawn.current;
      if (words && words(last) === words(time)) return;
      setNow(time);
    };
    const clock = clocks.get(ms) ?? makeClock(ms);
    clocks.set(ms, clock);
    clock.readers.add(read);
    // Drawn a while ago (a conversation shown again, a clock that starts now), it reads the time; just drawn, it has it.
    const time = Date.now();
    if (!outOfSight() && Math.abs(time - drawn.current.now) >= Math.min(ms, 1000)) read(time);
    return () => {
      clock.readers.delete(read);
      if (!clock.readers.size) {
        clock.dispose();
        clocks.delete(ms);
      }
    };
  }, [ms, drawn]);
  return now;
}
