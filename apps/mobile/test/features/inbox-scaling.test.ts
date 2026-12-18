import { expect, test } from "bun:test";
import { indexWaiting } from "../../src/features/activity/indexWaiting";

test("requests retain identity and count only approvals on the same card", () => {
  const requests = Array.from({ length: 1000 }, (_, i) => ({
    id: String(i),
    messageId: i % 5 === 0 ? null : String(i % 10),
  }));
  const { byId, counts } = indexWaiting(requests);
  expect(byId.size).toBe(1000);
  expect(byId.get("913")).toBe(requests[913]);
  expect(counts.size).toBe(8);
  expect(counts.get("3")).toBe(100);
  expect(counts.has("null")).toBe(false);
  expect(indexWaiting([]).counts.size).toBe(0);
});

test("appending and resolving requests updates counts without changing the previous page", () => {
  const first = [{ id: "a", messageId: "card" }];
  const second = [
    { id: "b", messageId: "card" },
    { id: "c", messageId: "other" },
  ];
  const before = indexWaiting(first);
  const loaded = indexWaiting([...first, ...second]);
  const after = indexWaiting(second);
  expect(loaded.counts.get("card")).toBe(2);
  expect(before.counts.get("card")).toBe(1);
  expect(after.byId.has("a")).toBe(false);
  expect(after.counts.get("card")).toBe(1);
  expect(after.counts.get("other")).toBe(1);
});
