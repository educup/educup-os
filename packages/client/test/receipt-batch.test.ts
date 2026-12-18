import { expect, test } from "bun:test";
import type { Message } from "../src/api/types";
import { applyReceiptEvent, type ReceiptsState, seedReceipt, seedReceipts } from "../src/realtime/receipts";

function listed(id: string, runId: string, status: string): Message {
  return {
    id,
    author: { type: "person", id: "u" },
    receipts: { seenBy: ["ada"], pickedBy: ["ada"], handled: [{ agentId: "ada", runId, status }], blocked: [] },
  } as unknown as Message;
}

test("one history batch matches sequential seeds, including concurrent events and repeated ids", () => {
  const first = listed("a", "old", "running");
  const last = listed("b", "same", "running");
  const before = seedReceipts({}, [first, last, listed("untouched", "other", "done")]);
  const live = applyReceiptEvent(before, {
    type: "message.handled",
    channelId: "c",
    messageId: "a",
    agentId: "ada",
    runId: "new",
    status: "done",
  });
  const messages = [
    listed("a", "old", "failed"),
    listed("b", "same", "done"),
    { ...last, mentionedAgentIds: ["ada"], meta: { referencedAgentIds: ["ada"] } },
    { id: "c", author: { type: "agent" }, mentionedAgentIds: ["ada"] } as unknown as Message,
    { id: "d", author: { type: "person" } } as unknown as Message,
  ];
  Object.freeze(live);
  const expected = messages.reduce((state, m) => seedReceipt(state, m, state[m.id] === before[m.id]), live);
  const result = seedReceipts(live, messages, before);
  expect(result).toEqual(expected);
  expect(result.a?.runOf?.ada).toBe("new");
  expect(result.untouched).toBe(live.untouched);
  expect(result.c?.byAgent).toBe(true);
  expect(result.d).toBeUndefined();
  expect(seedReceipts(result, [])).toBe(result);
});

test("a changed page copies the receipt collection once, an unchanged page never copies it", () => {
  let copies = 0;
  const count = (state: ReceiptsState) =>
    new Proxy(state, {
      ownKeys(target) {
        copies++;
        return Reflect.ownKeys(target);
      },
    });
  const page = Array.from({ length: 1000 }, (_, i) => listed(String(i), "r", "done"));
  const seeded = seedReceipts(count({}), page);
  expect(copies).toBe(1);
  expect(Object.keys(seeded)).toHaveLength(1000);
  const existing = count(seeded);
  expect(seedReceipts(existing, page)).toBe(existing);
  expect(copies).toBe(1);
});
