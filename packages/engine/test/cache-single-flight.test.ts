import { afterEach, expect, setSystemTime, test } from "bun:test";
import { sql } from "@agenteschat/db";
import { createTestDatabase } from "@agenteschat/db/testing";
import { enableCaches, TtlCache } from "../src";

afterEach(() => enableCaches(false));

/** A value that arrives when `release` is called, however many loads wait on it. */
function later<V>() {
  let release!: (value: V) => void;
  const value = new Promise<V>((resolve) => {
    release = resolve;
  });
  return { value, release };
}

test("misses while a load runs share it: one read for all of them", async () => {
  enableCaches();
  const cache = new TtlCache<string>(60_000);
  const row = later<string>();
  let loads = 0;
  const load = () => {
    loads++;
    return row.value;
  };
  const waiting = [cache.getOrLoad("org1:a", load), cache.getOrLoad("org1:a", load), cache.getOrLoad("org1:a", load)];
  row.release("v1");
  expect(await Promise.all(waiting)).toEqual(["v1", "v1", "v1"]);
  expect(loads).toBe(1);
  expect(cache.get("org1:a")).toBe("v1");
});

test("a miss after an invalidation reads again: the load under way may predate the write", async () => {
  enableCaches();
  const cache = new TtlCache<string>(60_000);
  const old = later<string>();
  const first = cache.getOrLoad("org1:a", () => old.value);
  cache.delete("org1:a");
  expect(await cache.getOrLoad("org1:a", async () => "after the write")).toBe("after the write");
  old.release("before the write");
  expect(await first).toBe("before the write");
  expect(cache.get("org1:a")).toBe("after the write");
});

test("a value `keep` refuses isn't shared: whoever waited on it reads again", async () => {
  enableCaches();
  const cache = new TtlCache<string | null>(60_000);
  const absent = later<string | null>();
  const keep = (value: string | null) => value !== null;
  const first = cache.getOrLoad("org1:bia", () => absent.value, keep);
  const second = cache.getOrLoad("org1:bia", async () => "member", keep);
  absent.release(null);
  expect(await first).toBeNull();
  expect(await second).toBe("member");
});

test("a miss inside a transaction reads on its own: the load under way outside may wait for the connection it holds", async () => {
  enableCaches();
  const { db, close } = await createTestDatabase();
  try {
    const cache = new TtlCache<string>(60_000);
    const outside = later<string>();
    const first = cache.getOrLoad("org1:a", () => outside.value);
    const inside = await db.transaction((tx) =>
      cache.getOrLoad("org1:a", async () => {
        await tx.execute(sql`select 1`);
        return "read in the transaction";
      }),
    );
    expect(inside).toBe("read in the transaction");
    outside.release("read outside");
    expect(await first).toBe("read outside");
    // Nor does a load inside one serve the misses outside it: what it read may never commit.
    const read = later<string>();
    const fromTransaction = db.transaction(() => cache.getOrLoad("org1:b", () => read.value));
    expect(await cache.getOrLoad("org1:b", async () => "committed")).toBe("committed");
    read.release("uncommitted");
    await fromTransaction;
  } finally {
    await close();
  }
});

test("unrelated deletes do not interrupt sharing, even during a burst across workspaces", async () => {
  enableCaches();
  const cache = new TtlCache<string>(60_000);
  const row = later<string>();
  let loads = 0;
  const readers = Array.from({ length: 51 }, () => {
    cache.delete("org1:b");
    cache.apply("deletePrefix", "org10:");
    return cache.getOrLoad("org1:a", () => {
      loads++;
      return row.value;
    });
  });
  row.release("current");
  await Promise.all(readers);
  expect(loads).toBe(1);
  expect(cache.get("org1:a")).toBe("current");
});

test("a detached load cannot remove its successor, including after a remote prefix delete or clear", async () => {
  enableCaches();
  for (const op of ["deletePrefix", "clear"] as const) {
    const cache = new TtlCache<string>(60_000);
    const old = later<string>();
    const fresh = later<string>();
    const first = cache.shareLoad("org1:a", () => old.value);
    cache.apply(op, "org1:");
    const second = cache.shareLoad("org1:a", () => fresh.value);
    old.release("old");
    expect(await first).toBe("old");
    const third = cache.shareLoad("org1:a", async () => "unexpected");
    fresh.release("fresh");
    expect(await Promise.all([second, third])).toEqual(["fresh", "fresh"]);
    expect(cache.get("org1:a")).toBeUndefined();
    expect(await cache.shareLoad("org1:a", async () => "later")).toBe("later");
  }
});

test("failed or synchronously invalidated loaders do not leave stale reads behind", async () => {
  enableCaches();
  const cache = new TtlCache<string>(60_000);
  await expect(
    cache.getOrLoad("a", () => {
      throw new Error("failed");
    }),
  ).rejects.toThrow("failed");
  await cache.getOrLoad("a", async () => {
    cache.delete("a");
    return "stale";
  });
  expect(cache.get("a")).toBeUndefined();
  expect(await cache.getOrLoad("a", async () => "new")).toBe("new");
});

test("what expired goes with the next write after a minute, read again or not", () => {
  const cache = new TtlCache<string>(30_000);
  const kept = () => [...(Reflect.get(cache, "entries") as Map<string, unknown>).keys()];
  const start = Date.now();
  try {
    cache.set("org1:a", "v");
    cache.set("org1:b", "v");
    setSystemTime(start + 45_000);
    cache.set("org1:c", "v");
    expect(kept()).toEqual(["org1:a", "org1:b", "org1:c"]);
    setSystemTime(start + 61_000);
    cache.set("org1:d", "v");
    expect(kept()).toEqual(["org1:c", "org1:d"]);
  } finally {
    setSystemTime();
  }
});
