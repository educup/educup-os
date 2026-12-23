/** What measures this process while it works, and has nothing to measure while it doesn't. */
export interface Gauge {
  rest(): void;
  wake(): void;
}

/** With nothing asked for this long and no job running, the gauges rest. */
export const REST_AFTER_MS = 30_000;
const LOOK_MS = 5_000;

/**
 * Whether this process has anything to do, so what measures it stops while it doesn't. The event loop's gauges run on a
 * timer of 10 ms: on a server nobody was using they were 6,000 wake-ups a minute and most of its processor time, and on
 * someone's own computer what kept the processor from resting. The next request wakes them before it is answered, and a
 * job within `LOOK_MS` of starting.
 */
export function watchActivity(
  options: { jobsRunning: () => number; restAfterMs?: number; lookMs?: number },
  now: () => number = Date.now,
) {
  const gauges = new Set<Gauge>();
  let askedAt = now();
  let resting = false;
  const wake = () => {
    if (!resting) return;
    resting = false;
    for (const gauge of gauges) gauge.wake();
  };
  const timer = setInterval(() => {
    if (options.jobsRunning() > 0) return wake();
    if (resting || now() - askedAt < (options.restAfterMs ?? REST_AFTER_MS)) return;
    resting = true;
    for (const gauge of gauges) gauge.rest();
  }, options.lookMs ?? LOOK_MS);
  timer.unref();
  return {
    /** Someone asks for something now. */
    noteRequest() {
      askedAt = now();
      wake();
    },
    /** How long nobody has. */
    idleMs: () => now() - askedAt,
    add(gauge: Gauge) {
      gauges.add(gauge);
      if (resting) gauge.rest();
    },
    stop: () => clearInterval(timer),
  };
}
