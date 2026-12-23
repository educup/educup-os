import { describe, expect, test } from "bun:test";
import { type Query, QueryCache, QueryClient, type QueryFilters } from "@tanstack/react-query";
import { keys } from "../src/api/keys";
import { applyUnreadEvent, cacheMessage, refreshRepliedThread } from "../src/api/queries";
import type { Message } from "../src/api/types";
import { IndexedQueryCache } from "../src/lib/indexed-query-cache";

const hashes = (list: Query[]) => list.map((q) => q.queryHash);

describe("IndexedQueryCache", () => {
  test("finds what TanStack's own cache finds, in the same order, as queries come and go", () => {
    const plain = new QueryClient({ queryCache: new QueryCache() });
    const indexed = new QueryClient({ queryCache: new IndexedQueryCache() });
    let seed = 11;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      // Its high bits: the low ones repeat within a few calls.
      return Math.floor((seed / 2147483648) * n);
    };
    const parts = ["org", "a", "b", "channel", "a,1:b", 1, 2, { tab: "all" }, { tab: "all", mine: true }, null, true];
    const key = () => Array.from({ length: rand(8) }, () => parts[rand(rand(3) ? 5 : parts.length)]);
    let most = 0;
    for (let i = 0; i < 6000; i++) {
      const queryKey = key();
      const filters: QueryFilters = {
        ...(rand(9) ? { queryKey } : {}),
        ...(rand(4) ? {} : { exact: true }),
        ...(rand(4) ? {} : { predicate: (q) => q.queryKey.length % 2 === 0 }),
        ...(rand(6) ? {} : { stale: true }),
      };
      const rand5 = rand(5);
      for (const qc of [plain, indexed]) {
        if (i % 3 === 0) qc.setQueryData(queryKey, i);
        else if (i % 17 === 0) qc.removeQueries({ ...filters, queryKey, exact: rand5 > 0 });
        else if (i % 1999 === 0) qc.clear();
      }
      most = Math.max(most, plain.getQueryCache().getAll().length);
      expect(hashes(indexed.getQueryCache().findAll(filters))).toEqual(hashes(plain.getQueryCache().findAll(filters)));
      expect(indexed.getQueryCache().find({ ...filters, queryKey })?.queryHash).toBe(
        plain.getQueryCache().find({ ...filters, queryKey })?.queryHash,
      );
    }
    expect(most).toBeGreaterThan(100);
  });

  test("whoever hears of a new query finds it, and of one gone doesn't", () => {
    const cache = new IndexedQueryCache();
    const qc = new QueryClient({ queryCache: cache });
    const heard: [string, number][] = [];
    cache.subscribe((e) => {
      if (e.type === "added" || e.type === "removed") heard.push([e.type, cache.findAll({ queryKey: ["a"] }).length]);
    });
    qc.setQueryData(["a", "b"], 1);
    qc.removeQueries({ queryKey: ["a", "b"] });
    expect(heard).toEqual([
      ["added", 1],
      ["removed", 0],
    ]);
  });

  test("a live event looks at its own conversation, however many are kept", () => {
    const line = {
      id: "m9",
      createdAt: "2026-12-23T10:00:00.000Z",
      counts: true,
      last: { authorType: "agent", authorId: "a", preview: "x", body: "x", meta: null, mediaKind: null },
    };
    const message = (id: string, channelId: string, threadId: string | null) =>
      ({
        id,
        channelId,
        threadId,
        author: { type: "agent", id: "a" },
        body: "",
        meta: {},
        createdAt: line.createdAt,
      }) as Message;
    const looksWith = (conversations: number) => {
      const qc = new QueryClient({ queryCache: new IndexedQueryCache() });
      let looks = 0;
      for (let c = 0; c < conversations; c++) {
        const id = `c${c}`;
        for (const key of [
          keys.messages("o", id),
          keys.thread("o", id, "t"),
          keys.olderPages("o", id),
          keys.consultations("o", id),
          ["org", "o", "agent", id, "detail"],
        ])
          qc.setQueryData(key, []);
      }
      qc.setQueryData(keys.channels("o"), [{ id: "c0", isMember: true, lastMessage: null }]);
      for (const q of qc.getQueryCache().getAll()) {
        const key = q.queryKey;
        Object.defineProperty(q, "queryKey", {
          get: () => {
            looks++;
            return key;
          },
        });
      }
      applyUnreadEvent(qc, "o", {
        type: "channel.activity",
        channelId: "c0",
        threadId: null,
        dm: false,
        message: line,
      } as never);
      cacheMessage(qc, "o", message("m1", "c0", null));
      cacheMessage(qc, "o", message("m2", "c0", "t"));
      refreshRepliedThread(qc, "o", "t", { channelId: "c0" });
      return looks;
    };
    expect(looksWith(3)).toBeGreaterThan(0);
    expect(looksWith(200)).toBe(looksWith(3));
  });
});

test("a reply marks its own conversation's thread lines and the workspace's lists, never another's lines", () => {
  const qc = new QueryClient();
  const [mine, other, all] = [
    keys.channelThreads("o", "c1", "all"),
    keys.channelThreads("o", "c2", "all"),
    keys.threadList("o", {}),
  ];
  for (const key of [mine, other, all]) qc.setQueryData(key, { threads: [], nextCursor: null });
  refreshRepliedThread(qc, "o", "t1", { channelId: "c1" });
  expect([mine, other, all].map((k) => qc.getQueryState(k)?.isInvalidated)).toEqual([true, false, true]);
});
