import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { aheadPane, conversationAt, createAhead, KEYS_REST_MS, REST_MS } from "@/lib/ahead";

/** A server that takes `ms` to answer each conversation, and what was asked of it. */
function sidebar(ms = 300, kept: string[] = []) {
  const asked: string[] = [];
  const ready: string[] = [];
  let busy = 0;
  let most = 0;
  const ahead = createAhead<string>({
    keyOf: (place) => place,
    read: (place) => {
      if (kept.includes(place)) return null;
      asked.push(place);
      busy += 1;
      most = Math.max(most, busy);
      return new Promise<void>((ok) =>
        setTimeout(() => {
          busy -= 1;
          ok();
        }, ms),
      );
    },
    ready: (place) => ready.push(place),
  });
  return { ahead, asked, ready, most: () => most };
}
/** Time passes, answers included. */
const pass = async (ms: number) => {
  for (let left = ms; left > 0; left -= 10) {
    jest.advanceTimersByTime(Math.min(10, left));
    await Promise.resolve();
    await Promise.resolve();
  }
};
const ROWS = Array.from({ length: 30 }, (_, i) => `row ${i}`);

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

describe("a conversation is read before its press", () => {
  test("once the pointer rests on its row, and it is ready while the pointer is still there", async () => {
    const { ahead, asked, ready } = sidebar();
    ahead.rest("ada");
    await pass(REST_MS - 10);
    expect(asked).toEqual([]);
    // Moving over the parts of the same row is still the same rest.
    ahead.rest("ada");
    await pass(10);
    expect(asked).toEqual(["ada"]);
    expect(ready).toEqual([]);
    await pass(300);
    expect(ready).toEqual(["ada"]);
  });

  test("the keys rest longer", async () => {
    const { ahead, asked } = sidebar();
    for (const row of ROWS.slice(0, 10)) {
      ahead.rest(row, KEYS_REST_MS);
      await pass(100);
    }
    expect(asked).toEqual([]);
    await pass(60);
    expect(asked).toEqual(["row 9"]);
  });

  test("at once as it is pressed, whatever else is on its way", async () => {
    const { ahead, asked, ready } = sidebar();
    ahead.rest("ada");
    await pass(REST_MS);
    ahead.leave();
    ahead.press("theo");
    expect(asked).toEqual(["ada", "theo"]);
    ahead.press("theo");
    await pass(400);
    // Pressed: nothing more is made of it.
    expect(ready).toEqual([]);
  });

  test("a press on the one already being read asks for nothing more", async () => {
    const { ahead, asked, ready } = sidebar();
    ahead.rest("ada");
    await pass(REST_MS + 100);
    ahead.press("ada");
    expect(asked).toEqual(["ada"]);
    await pass(200);
    expect(ready).toEqual([]);
  });

  test("one that is kept and current is ready with nothing asked", async () => {
    const { ahead, asked, ready } = sidebar(300, ["ada"]);
    ahead.rest("ada");
    await pass(REST_MS);
    expect([asked, ready]).toEqual([[], ["ada"]]);
  });
});

describe("the server doesn't pay for the rows the pointer crosses", () => {
  /** Down the thirty rows and back up, `ms` on each, moving all along or stopping on each, then off the list. */
  const cross = async (ms: number, moving: boolean, answer = 300) => {
    const { ahead, asked, most, ready } = sidebar(answer);
    for (const row of [...ROWS, ...ROWS.slice(0, -1).toReversed()]) {
      ahead.rest(row);
      for (let left = ms; left > 0; left -= 10) {
        if (moving) ahead.stir();
        await pass(Math.min(10, left));
      }
    }
    ahead.leave();
    await pass(2000);
    return { asked: asked.length, most: most(), ready: ready.length };
  };

  test("crossing without stopping, however slowly: none", async () => {
    for (const ms of [16, 50, 100, 400]) expect(await cross(ms, true)).toEqual({ asked: 0, most: 0, ready: 0 });
    // Nor stopping on each for less than a rest.
    expect(await cross(REST_MS - 10, false)).toEqual({ asked: 0, most: 0, ready: 0 });
  });

  test("stopping 100 ms on each of the fifty-nine rows of the way: one at a time, one row in three", async () => {
    const { asked, most, ready } = await cross(100, false);
    expect(most).toBe(1);
    expect(asked).toBeLessThanOrEqual(20);
    expect(ready).toBe(0);
  });

  test("the one waiting its turn is let go of when the pointer leaves it", async () => {
    const { ahead, asked } = sidebar();
    ahead.rest("ada");
    await pass(REST_MS);
    ahead.rest("theo");
    await pass(REST_MS + 20);
    ahead.leave();
    await pass(1000);
    expect(asked).toEqual(["ada"]);
  });

  test("the one waiting its turn goes when its turn comes, if the pointer is still on it", async () => {
    const { ahead, asked, ready } = sidebar();
    ahead.rest("ada");
    await pass(REST_MS);
    ahead.rest("theo");
    await pass(1000);
    expect(asked).toEqual(["ada", "theo"]);
    expect(ready).toEqual(["theo"]);
  });
});

test("the conversation an address opens", () => {
  const at = (href: string) => conversationAt(href, "https://app.example.com/org/o1/home");
  expect(at("/org/o1/c/c1")).toEqual({ orgId: "o1", kind: "channel", id: "c1" });
  expect(at("https://app.example.com/org/o1/dm/agent/a1")).toEqual({ orgId: "o1", kind: "dm-agent", id: "a1" });
  expect(at("/org/o1/dm/person/u1")).toEqual({ orgId: "o1", kind: "dm-person", id: "u1" });
  // At a message or in a thread: read as ever, but not drawn, which would be its end.
  expect(at("/org/o1/c/c1?m=m1")?.within).toBe(true);
  for (const other of [
    "/org/o1/issues",
    "/org/o1/c/c1/settings",
    "https://elsewhere.example/org/o1/c/c1",
    "mailto:a@b.c",
  ])
    expect(at(other)).toBeNull();
});

test("a press drops the drawing that isn't finished, and keeps the one that is", () => {
  const place = { orgId: "o1", kind: "channel" as const, id: "c1" };
  aheadPane.draw(place, "seen");
  aheadPane.settle();
  expect(aheadPane.get()).toBeNull();
  aheadPane.draw(place, "seen");
  aheadPane.drawn(aheadPane.get()?.born ?? 0);
  aheadPane.settle();
  expect(aheadPane.get()?.id).toBe("c1");
  aheadPane.drop();
});
