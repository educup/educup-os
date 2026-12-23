import { expect, jest, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { keys } from "../src/api/keys";
import {
  applyReceipts,
  mayReviseMessage,
  queueMessageAck,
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
  // Only got there: it waits for its reading a little longer.
  expect(sent.map((s) => s.user)).toEqual(["reader"]);
  await Bun.sleep(1100);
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
test("a message that arrives on screen says it got there and was read in one request", async () => {
  const sent: Ack[][] = [];
  const api = {
    messageHistory: { acknowledge: async (_: string, __: string, acks: Ack[]) => void sent.push(acks) },
  } as unknown as ApiClient;
  const off = { ...incoming, id: "off screen" };
  queueMessageAck(api, "org", "reader", incoming, false);
  queueMessageAck(api, "org", "reader", off, false);
  await Bun.sleep(800);
  queueMessageAck(api, "org", "reader", incoming, true);
  await Bun.sleep(230);
  const { createdAt: version } = incoming;
  expect(sent).toEqual([
    [
      { id: "message", version, read: true },
      { id: "off screen", version, read: false },
    ],
  ]);
  await Bun.sleep(400);
  expect(sent).toHaveLength(1);
});
test("a burst of receipts reads a conversation at its start and at its end; an edit reads it each time", () => {
  jest.useFakeTimers();
  try {
    const qc = new QueryClient();
    const list = keys.messages("org", "channel");
    /** Whether the list was asked for again since the last look. */
    const asked = () => {
      const was = qc.getQueryState(list)?.isInvalidated;
      qc.setQueryData(list, []);
      return was;
    };
    asked();
    reloadReceipts(qc, "org", "channel", false);
    expect(asked()).toBe(true);
    for (let i = 0; i < 20; i++) reloadReceipts(qc, "org", "channel", false);
    expect(asked()).toBe(false);
    // Its words changed: at once, whatever the receipts wait for.
    reloadReceipts(qc, "org", "channel", true);
    expect(asked()).toBe(true);
    jest.advanceTimersByTime(500);
    expect(asked()).toBe(true);
    jest.advanceTimersByTime(5000);
    expect(asked()).toBe(false);
  } finally {
    jest.runAllTimers();
    jest.useRealTimers();
  }
});
test("receipts that bring their counts go into the lists, which aren't read again nor taken for fresh", async () => {
  const qc = new QueryClient();
  const list = keys.messages("org", "channel");
  const thread = keys.thread("org", "channel", "message");
  const { createdAt: version } = incoming;
  const delivery = { readCount: 2, readAt: version, deliveredAt: version };
  const other = { ...incoming, id: "other" };
  qc.setQueryData(list, [incoming, other], { updatedAt: 1000 });
  qc.setQueryData(thread, [{ ...incoming, delivery: { ...delivery, readCount: 3 } }], { updatedAt: 1000 });
  const event = (receipts?: { id: string; version: string; delivery: typeof delivery }[]) =>
    ({ type: "message.receipts", channelId: "channel", receipts }) as const;
  applyReceipts(qc, "org", event([{ id: "message", version, delivery }]));
  const [changed, same] = qc.getQueryData<Message[]>(list) ?? [];
  expect(changed?.delivery).toEqual(delivery);
  expect(same).toBe(other);
  expect(qc.getQueryState(list)).toMatchObject({ isInvalidated: false, dataUpdatedAt: 1000 });
  // A later read already said more, and an edit's words have receipts of their own.
  expect(qc.getQueryData<Message[]>(thread)?.[0]?.delivery?.readCount).toBe(3);
  applyReceipts(qc, "org", event([{ id: "other", version: "2025-01-01T00:00:10.123Z", delivery }]));
  expect(qc.getQueryData<Message[]>(list)?.[1]).toBe(other);

  // Marked out of date, it stays so.
  void qc.invalidateQueries({ queryKey: list, refetchType: "none" });
  applyReceipts(qc, "org", event([{ id: "other", version, delivery }]));
  expect(qc.getQueryData<Message[]>(list)?.[1]?.delivery).toEqual(delivery);
  expect(qc.getQueryState(list)?.isInvalidated).toBe(true);

  // A read that left before them lands without them: they go in again.
  const answer = Promise.withResolvers<Message[]>();
  const reading = qc.fetchQuery({ queryKey: list, queryFn: () => answer.promise });
  applyReceipts(qc, "org", event([{ id: "message", version, delivery }]));
  answer.resolve([incoming, other]);
  await reading;
  await Bun.sleep(1);
  expect(qc.getQueryData<Message[]>(list)?.[0]?.delivery).toEqual(delivery);

  // An older server brings none: the conversation reads.
  expect(qc.getQueryState(list)?.isInvalidated).toBe(false);
  applyReceipts(qc, "org", event());
  expect(qc.getQueryState(list)?.isInvalidated).toBe(true);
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
