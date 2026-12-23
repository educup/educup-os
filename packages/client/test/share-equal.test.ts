import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { shareEqual } from "../src/lib/share-equal";

const message = (n: number, over: object = {}) => ({
  id: `m${n}`,
  body: `words ${n}`,
  author: { type: "person", id: "ana" },
  meta: { quotes: [{ text: "a" }] },
  reactions: [],
  ...over,
});
/** The same data as the server would send it again: no object of it the same. */
const again = <T>(data: T): T => structuredClone(data);

describe("shareEqual", () => {
  test("what is equal stays the same object, whole", () => {
    const was = { threads: [message(1), message(2)], nextCursor: null };
    expect(shareEqual(was, again(was))).toBe(was);
  });

  test("a list that moved by one keeps every item it still has; only the new one is new", () => {
    const was = [message(1), message(2), message(3)];
    const next = again([message(2), message(3), message(4)]);
    const shared = shareEqual(was, next) as typeof was;
    expect(shared).toEqual(next);
    expect(shared).not.toBe(was);
    expect(shared[0]).toBe(was[1] as (typeof was)[0]);
    expect(shared[1]).toBe(was[2] as (typeof was)[0]);
    expect(shared[2]).toBe(next[2] as (typeof was)[0]);
  });

  test("an item that changed is a new object that keeps the parts that didn't", () => {
    const was = [message(1), message(2)];
    const shared = shareEqual(was, again([message(2, { body: "edited" }), message(1)])) as typeof was;
    expect(shared[0]).toEqual(message(2, { body: "edited" }));
    expect(shared[0]?.meta).toBe(was[1]?.meta as (typeof was)[0]["meta"]);
    expect(shared[1]).toBe(was[0] as (typeof was)[0]);
  });

  test("a new order is a new list, of the same items", () => {
    const was = [message(1), message(2)];
    const shared = shareEqual(was, again([message(2), message(1)])) as typeof was;
    expect(shared.map((m) => m.id)).toEqual(["m2", "m1"]);
    expect(shared).not.toBe(was);
  });

  test("a field that went or came is a change, undefined or not", () => {
    const was = { a: 1, b: undefined as number | undefined };
    expect(Object.keys(shareEqual(was, { a: 1 }) as object)).toEqual(["a"]);
    expect(Object.keys(shareEqual({ a: 1 }, was) as object)).toEqual(["a", "b"]);
  });

  test("anything but plain data is taken as it comes", () => {
    const when = new Date(0);
    const map = new Map([["a", 1]]);
    expect(shareEqual(new Date(0), when)).toBe(when);
    expect(shareEqual(new Map([["a", 1]]), map)).toBe(map);
    expect(shareEqual(undefined, when)).toBe(when);
  });

  test("whatever the lists hold, the result says what the new one says", () => {
    let seed = 7;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const items = () =>
      Array.from({ length: rand(8) }, () =>
        [
          // Names met twice, items with none, and values among them.
          () => ({ id: `i${rand(4)}`, n: rand(3), list: Array.from({ length: rand(3) }, () => rand(2)) }),
          () => ({ userId: `i${rand(4)}`, n: rand(2) }),
          () => ({ n: rand(3) }),
          () => rand(3),
          () => null,
        ][rand(5)]?.(),
      );
    for (let i = 0; i < 2000; i++) {
      const [was, next] = [{ items: items() }, { items: items() }];
      const [wasSaid, nextSaid] = [JSON.stringify(was), JSON.stringify(next)];
      expect(JSON.stringify(shareEqual(was, next))).toBe(nextSaid);
      // Neither is written to.
      expect([JSON.stringify(was), JSON.stringify(next)]).toEqual([wasSaid, nextSaid]);
    }
  });

  test("as a client's `structuralSharing`, a list read again after it moved keeps its items", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { structuralSharing: shareEqual } } });
    const queryKey = ["messages"];
    const was = await qc.fetchQuery({ queryKey, queryFn: () => [message(1), message(2)] });
    await qc.fetchQuery({ queryKey, queryFn: () => again([message(2), message(3)]) });
    expect(qc.getQueryData<typeof was>(queryKey)?.[0]).toBe(was[1] as (typeof was)[0]);
  });
});

test("a list patched in one place compares only that item", () => {
  let read = 0;
  /** A row that counts each time something looks into it. */
  const row = (id: string) =>
    new Proxy(
      { id, unread: 0 },
      {
        get: (of, field, self) => {
          read += 1;
          return Reflect.get(of, field, self);
        },
      },
    );
  const was = Array.from({ length: 500 }, (_, i) => row(`c${i}`));
  const next = was.map((r, i) => (i === 250 ? { id: "c250", unread: 1 } : r));
  read = 0;
  const kept = shareEqual(was, next) as typeof was;
  expect(kept[250]).toEqual({ id: "c250", unread: 1 });
  expect(kept[0] === was[0] && kept[499] === was[499]).toBe(true);
  expect(read).toBeLessThan(20);
});
