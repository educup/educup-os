import { expect, test } from "bun:test";
import { type DeskApi, executeBatch, reviewBatch, successor } from "../src/lib/support-desk";
import type { Intent } from "../src/lib/support-types";

const rows = Array.from({ length: 12 }, (_, i) => ({ externalId: String(i + 1), version: 1 }));
test("review concurrency is bounded and preserves selection order even with partial failures, while execution is serial", async () => {
  let pending = 0,
    peak = 0;
  const executed: string[] = [];
  const api: DeskApi = {
    async get() {
      throw Error("No reads");
    },
    async post<T>(path: string, value: unknown) {
      if (path === "review") {
        pending += 1;
        peak = Math.max(peak, pending);
        const v = value as Intent;
        await new Promise((resolve) => setTimeout(resolve, v.externalId === "1" ? 10 : 0));
        pending -= 1;
        if (v.externalId === "2") throw Error("Removed");
        return { ...v, confirmation: v.id } as T;
      }
      if (path !== "execute") throw Error("Unexpected endpoint");
      const { request, confirmation } = value as { request: Intent; confirmation: string };
      expect(confirmation).toEqual(request.id);
      pending++;
      peak = Math.max(peak, pending);
      executed.push(request.externalId);
      await Promise.resolve();
      pending--;
      if (request.externalId === "5") throw Error("No response");
      return { state: "done" } as T;
    },
  };
  const ready = await reviewBatch(api, rows, { kind: "close" });
  expect(peak).toBe(3);
  const expected = rows.map((r) => r.externalId).filter((id) => id !== "2");
  expect(ready.reviews.map((v) => v.intent.externalId)).toEqual(expected);
  expect(ready.reviews.every((v) => v.intent.bulk)).toBe(true);
  expect(ready.errors.map((r) => r.externalId)).toEqual(["2"]);
  expect(executed).toEqual([]);
  peak = 0;
  const result = await executeBatch(api, ready);
  expect(peak).toBe(1);
  expect(executed).toEqual(expected);
  expect(result.filter((v) => v.state === "uncertain").map((v) => v.externalId)).toEqual(["5"]);
  expect(result).toHaveLength(rows.length);
  const cancel = new AbortController();
  cancel.abort();
  await expect(reviewBatch(api, rows, { kind: "open" }, cancel.signal)).rejects.toThrow();
  expect((await executeBatch(api, ready, cancel.signal)).filter((r) => r.state === "cancelled")).toHaveLength(11);
  expect(executed).toEqual(expected);
  await expect(reviewBatch(api, [...rows, ...rows], { kind: "close" })).rejects.toThrow();
  expect(successor(rows, { externalId: "3", version: 1 })).toEqual(rows[3]);
  expect(successor(rows, { externalId: "12", version: 1 })).toBeUndefined();
  expect(successor(rows, { externalId: "0", version: 1 })).toBeUndefined();
});
