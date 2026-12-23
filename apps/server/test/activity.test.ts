import { expect, test } from "bun:test";
import { watchActivity } from "../src/activity";
import { watchEventLoopLag } from "../src/event-loop-lag";
import { watchLoad } from "../src/load-shed";

/** What measures the server rests while nobody asks for anything and no job runs. */

/** Polls until the process is said to be overloaded, for up to a second. */
const overloads = async (load: ReturnType<typeof watchLoad>) => {
  for (let i = 0; i < 100 && load.overloaded() === null; i++) await Bun.sleep(10);
  return load.overloaded();
};

const block = (ms: number) => {
  const until = performance.now() + ms;
  while (performance.now() < until) {}
};

test("the gauges rest once nothing is asked nor runs, and wake with either", async () => {
  let jobs = 0;
  let now = 0;
  const said: string[] = [];
  const activity = watchActivity({ jobsRunning: () => jobs, restAfterMs: 1_000, lookMs: 5 }, () => now);
  activity.add({ rest: () => void said.push("rest"), wake: () => void said.push("wake") });
  try {
    await Bun.sleep(30);
    expect(said).toEqual([]);
    now = 1_000;
    expect(activity.idleMs()).toBe(1_000);
    await Bun.sleep(30);
    expect(said).toEqual(["rest"]);
    // One added meanwhile rests too.
    const late: string[] = [];
    activity.add({ rest: () => void late.push("rest"), wake: () => void late.push("wake") });
    expect(late).toEqual(["rest"]);
    // A request wakes them before it is answered, not at the next look.
    activity.noteRequest();
    expect([said.at(-1), late.at(-1), activity.idleMs()]).toEqual(["wake", "wake", 0]);
    now = 5_000;
    await Bun.sleep(30);
    expect(said).toEqual(["rest", "wake", "rest"]);
    jobs = 1;
    await Bun.sleep(30);
    expect(said.at(-1)).toBe("wake");
    // A job that runs for long keeps them awake, whoever asked for it.
    now = 60_000;
    await Bun.sleep(30);
    expect(said).toHaveLength(4);
  } finally {
    activity.stop();
  }
});

test("an overloaded process that is left alone is no longer so, and sees the next block after it wakes", async () => {
  const warned: string[] = [];
  let pings = 0;
  const load = watchLoad(
    {
      ping: async () => void pings++,
      sockets: () => 0,
      limits: { eventLoopMs: 100, dbWaitMs: 0, sockets: 0 },
      log: { warn: (message) => void warned.push(message) },
    },
    100,
  );
  try {
    await Bun.sleep(20);
    block(250);
    expect(await overloads(load)).toBe("event_loop");
    load.rest();
    expect(load.overloaded()).toBeNull();
    expect(warned.at(-1)).toBe("no longer overloaded");
    const before = pings;
    block(200);
    await Bun.sleep(250);
    expect([load.overloaded(), pings]).toEqual([null, before]);
    load.wake();
    expect(pings).toBe(before + 1);
    await Bun.sleep(20);
    block(250);
    expect(await overloads(load)).toBe("event_loop");
  } finally {
    load.stop();
  }
});

test("the lag's window ends as it rests, and its last reading stays", async () => {
  const windows: unknown[] = [];
  const lag = watchEventLoopLag({ info: (_message, attrs) => void windows.push(attrs?.windowMs) }, 60_000);
  await Bun.sleep(50);
  block(120);
  await Bun.sleep(50);
  lag.rest();
  expect(lag()?.maxMs).toBeGreaterThanOrEqual(100);
  expect(windows).toHaveLength(1);
  expect(windows[0] as number).toBeLessThan(5_000);
  await Bun.sleep(60);
  lag.wake();
  expect(windows).toHaveLength(1);
  lag.rest();
});
