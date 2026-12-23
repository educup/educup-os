import { expect, jest, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { keys } from "../src/api/keys";
import {
  mayReviseMessage,
  queueMessageAck,
  RECEIPTS_BURST_MS,
  receiptGroups,
  reloadReceipts,
} from "../src/api/message-history";
import type { Ack } from "../src/api/message-history-api";
import type { ApiClient, Message } from "../src/index";

const incoming = {
  id: "message",
  channelId: "channel",
  createdAt: "2025-01-01T00:00:00.123Z",
  author: { type: "person", id: "writer" },
  meta: {},
} as Message;
test("client batches delivery and read by exact version, destination and identity", async () => {
  const sent: { channel: string; user: string; acks: Ack[] }[] = [];
  const api = {
    messageHistory: {
      acknowledge: async (_: string, channel: string, acks: Ack[], user: string) => {
        sent.push({ channel, user, acks });
      },
    },
  } as unknown as ApiClient;
  for (const read of [false, true, true, false]) queueMessageAck(api, "org", "reader", incoming, read);
  queueMessageAck(api, "org", "reader", { ...incoming, editedAt: "2025-01-01T00:00:10.123Z" }, false);
  queueMessageAck(api, "org", "writer", incoming, true);
  queueMessageAck(api, "org", "reader", { ...incoming, deletedAt: incoming.createdAt }, true);
  queueMessageAck(api, "org", "another", incoming, false);
  await Bun.sleep(230);
  expect(sent).toEqual([
    {
      channel: "channel",
      user: "reader",
      acks: [
        { id: "message", version: incoming.createdAt, read: true },
        { id: "message", version: "2025-01-01T00:00:10.123Z", read: false },
      ],
    },
    { channel: "channel", user: "another", acks: [{ id: "message", version: incoming.createdAt, read: false }] },
  ]);
});
test("the human author can edit remotely persisted messages, not other people's or an agent's", () => {
  expect(mayReviseMessage(incoming, "writer")).toBe(true);
  expect(mayReviseMessage(incoming, "reader")).toBe(false);
  expect(mayReviseMessage({ ...incoming, author: { id: "writer", type: "agent" } }, "writer")).toBe(false);
});

test("receipt groups are exclusive, omit empty groups and keep dates across local days", () => {
  const version = "2026-12-16T11:42:31";
  const later = "2026-12-16T11:43:10";
  const tomorrow = "2026-12-17T08:35:10";
  const pending = { userId: "1", name: "Sam", deliveredAt: null, readAt: null };
  const delivered = { ...pending, userId: "2", deliveredAt: tomorrow };
  const read = { ...pending, userId: "3", deliveredAt: version, readAt: later };
  const groups = receiptGroups([pending, delivered, read, { ...read, userId: "4" }], version, "es-MX");
  expect(groups.map((g) => [g.status, g.rows.map((r) => r.userId)])).toEqual([
    ["read", ["3", "4"]],
    ["delivered", ["2"]],
    ["pending", ["1"]],
  ]);
  expect(groups[0]?.rows[0]?.time).toBe(new Date(later).toLocaleTimeString("es-MX"));
  expect(groups[1]?.rows[0]?.time).toBe(new Date(tomorrow).toLocaleString("es-MX"));
  expect(groups[2]?.rows[0]?.time).toBeUndefined();
  expect(receiptGroups([pending], version, "en").map((g) => g.status)).toEqual(["pending"]);
  expect(receiptGroups([], version, "en")).toEqual([]);
});

test("a message read by many reads its conversation again at once and once more, not once per reader", () => {
  jest.useFakeTimers();
  try {
    const qc = new QueryClient();
    const key = keys.messages("o1", "c1");
    qc.setQueryData(key, []);
    let reads = 0;
    // Each time it is marked, a list on screen reads.
    const off = qc.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.action.type === "invalidate") reads++;
    });
    const heard = () => {
      const before = reads;
      qc.setQueryData(key, []);
      reloadReceipts(qc, "o1", "c1", false);
      return reads - before;
    };
    expect(heard()).toBe(1);
    for (let n = 0; n < 39; n++) expect(heard()).toBe(0);
    // Another conversation's don't wait for these.
    qc.setQueryData(keys.messages("o1", "c2"), []);
    reloadReceipts(qc, "o1", "c2", false);
    expect(qc.getQueryState(keys.messages("o1", "c2"))?.isInvalidated).toBe(true);
    reads = 0;
    jest.advanceTimersByTime(RECEIPTS_BURST_MS);
    expect(reads).toBe(1);
    // Quiet since: nothing more is read, and the next one is read at once.
    qc.setQueryData(key, []);
    jest.advanceTimersByTime(RECEIPTS_BURST_MS * 3);
    expect(reads).toBe(1);
    expect(heard()).toBe(1);
    // An edit never waits.
    qc.setQueryData(key, []);
    reloadReceipts(qc, "o1", "c1", true);
    expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
    off();
  } finally {
    jest.useRealTimers();
  }
});
