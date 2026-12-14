import { expect, test } from "bun:test";
import { resources } from "@agenteschat/i18n";
import i18next from "i18next";
import type { ActiveRun, ChannelEvent, Message } from "../src/api/types";
import { answeringStep, barStep } from "../src/lib/work";
import { applyReceiptEvent, receiptView, seedReceipt } from "../src/realtime/receipts";
import { applyChannelEvent, emptyStreams, reconcileRuns } from "../src/realtime/streams";

/**
 * An external agent's "is answering" (`set_working`, ADR 0281 §6): the wake's id stands for a run that doesn't exist,
 * so the row has nothing to stop and says only that it answers; the receipt reads seen once handed off, answering while
 * it says so, and answered only on its answer, never on an interim post.
 */

const where = { channelId: "c1", agentId: "grok", runId: "wake-1" };
const asked = {
  id: "m1",
  channelId: "c1",
  threadId: null,
  author: { type: "person", id: "u1" },
  mentionedAgentIds: ["grok"],
  meta: {},
} as unknown as Message;
const reply = (meta: Record<string, unknown>) =>
  ({
    type: "message.created",
    channelId: "c1",
    messageId: "r1",
    message: {
      id: "r1",
      channelId: "c1",
      threadId: "m1",
      agentRunId: null,
      author: { type: "agent", id: "grok" },
      meta,
    },
  }) as unknown as ChannelEvent;

const phase = (state: ReturnType<typeof seedReceipt>) => state.m1?.agents.find(([id]) => id === "grok")?.[1];

test("the receipt: seen once handed off, answering on set_working, still answering on an interim post, answered on the answer", () => {
  let s = seedReceipt({}, asked);
  expect(phase(s)).toBe("picked");
  // The hand-off: run.finished, then released (seen).
  s = applyReceiptEvent(s, {
    type: "message.routed",
    channelId: "c1",
    messageId: "m1",
    seenBy: ["grok"],
    pickedBy: ["grok"],
    runs: [{ agentId: "grok", runId: "run-1" }],
    strategy: "mention",
  });
  s = applyReceiptEvent(s, {
    type: "run.finished",
    channelId: "c1",
    threadId: "m1",
    agentId: "grok",
    runId: "run-1",
    status: "done",
  });
  s = applyReceiptEvent(s, {
    type: "agent.run.released",
    channelId: "c1",
    threadId: "m1",
    agentId: "grok",
    runId: "run-1",
    messageId: "m1",
  });
  expect(phase(s)).toBe("seen");
  expect(receiptView(s.m1).status).toBeNull();
  s = applyReceiptEvent(s, { type: "message.claimed", ...where, messageId: "m1" });
  expect(phase(s)).toBe("claimed");
  expect(receiptView(s.m1).status).toEqual({ kind: "claimed", agents: ["grok"] });
  s = applyReceiptEvent(s, reply({ external: { interim: true } }));
  expect(phase(s)).toBe("claimed");
  s = applyReceiptEvent(s, reply({ external: {} }));
  expect(phase(s)).toBe("handled");
  // Its time ran out without an answer: seen again (another message's receipt).
  let t = applyReceiptEvent(seedReceipt({}, asked), { type: "message.claimed", ...where, messageId: "m1" });
  t = applyReceiptEvent(t, { type: "agent.run.released", ...where, threadId: "m1", messageId: "m1" });
  expect(phase(t)).toBe("seen");
});

test("the row: an external agent's 'is answering', nothing to stop, kept by the server's list and gone on agent.idle", () => {
  let s = applyChannelEvent(emptyStreams, {
    type: "agent.thinking",
    ...where,
    threadId: "m1",
    external: true,
  } as ChannelEvent);
  expect(s.runs["wake-1"]).toMatchObject({ agentId: "grok", status: "thinking", external: true });
  const active: ActiveRun = {
    runId: "wake-1",
    agentId: "grok",
    channelId: "c1",
    threadId: "m1",
    status: "running",
    triggerMessageId: "m1",
    external: true,
  };
  // A reload makes the row from the list alone, flagged too.
  const fresh = reconcileRuns(emptyStreams, "c1", [active]);
  expect(fresh.runs["wake-1"]?.external).toBe(true);
  s = reconcileRuns(s, "c1", [active]);
  expect(s.runs["wake-1"]?.external).toBe(true);
  s = applyChannelEvent(s, { type: "agent.idle", ...where, threadId: "m1" } as ChannelEvent);
  expect(s.runs["wake-1"]).toBeUndefined();
});

test("its line says it is answering, in the words of '{{name}} is answering…'", () => {
  for (const [lng, words] of [
    ["en", "is answering…"],
    ["es", "está respondiendo…"],
  ] as const) {
    const i18n = i18next.createInstance();
    void i18n.init({ lng, fallbackLng: "en", resources, initAsync: false });
    expect(answeringStep(i18n.t, "Nicole")).toBe(words);
    expect(barStep(i18n.t, { status: "thinking", external: true }, lng, Date.now(), "Nicole")).toBe(words);
    // An agent of ours still says what it does.
    expect(barStep(i18n.t, { status: "thinking" }, lng, Date.now(), "Nicole")).not.toBe(words);
  }
});
