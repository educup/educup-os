import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type Message, outbox } from "@agenteschat/client";
import { QueryClient } from "@tanstack/react-query";
import { adoptLeftOutboxes, forgetLeftOutboxes, webOutboxStore } from "../src/lib/outbox-store";

const msg = (clientId: string, author = "u1") =>
  ({
    id: `local-${clientId}`,
    channelId: "c1",
    threadId: null,
    author: { type: "person", id: author },
    body: clientId,
    meta: {},
    clientId,
    local: "pending",
    createdAt: "2026-12-23T10:00:00.000Z",
  }) as unknown as Message;
const left = (name: string, ...messages: Message[]) =>
  localStorage.setItem(`agentes.outbox.${name}`, JSON.stringify(messages.map((message) => ({ orgId: "o1", message }))));
const names = () => Object.keys(localStorage).filter((k) => k.startsWith("agentes.outbox."));

/** The browser's locks, with these held by pages still open. */
function withLocks(...open: string[]) {
  const held = new Set(open.map((name) => `agentes.outbox.${name}`));
  const request = async (name: string, a: unknown, b?: (lock: unknown) => unknown) => {
    const run = (b ?? a) as (lock: unknown) => unknown;
    if (held.has(name)) return run(null);
    held.add(name);
    try {
      return await run({ name });
    } finally {
      held.delete(name);
    }
  };
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request } });
}

const qc = new QueryClient();
const off = outbox.keep(qc, webOutboxStore);
afterEach(() => {
  for (const m of outbox.of("o1")) outbox.remove(m.clientId ?? "");
  localStorage.clear();
  sessionStorage.clear();
  Reflect.deleteProperty(navigator, "locks");
});
process.on("exit", off);

test("a message is put down as it leaves, where a closed tab doesn't take it, and goes with its answer", () => {
  outbox.sending("o1", msg("k1"));
  expect(outbox.has("k1")).toBe(false);
  expect(names()).toHaveLength(1);
  expect(localStorage.getItem(names()[0] ?? "")).toContain("k1");
  expect(sessionStorage.getItem("agentes.outbox")).toContain("k1");
  outbox.remove("k1");
  expect(names()).toHaveLength(0);
});

test("the next page takes in what a closed one left, in its place, and leaves an open one's and another account's", async () => {
  withLocks("open");
  left("closed", msg("k1"), msg("k2"));
  left("open", msg("k3"));
  left("theirs", msg("k4", "u9"));
  localStorage.setItem("agentes.outbox.broken", "{");
  qc.setQueryData(["org", "o1", "channel", "c1", "messages"], []);

  expect(await adoptLeftOutboxes(qc, "u1")).toBe(2);

  expect(outbox.of("o1").map((m) => m.clientId)).toEqual(["k1", "k2"]);
  expect(qc.getQueryData<Message[]>(["org", "o1", "channel", "c1", "messages"])?.map((m) => m.clientId)).toEqual([
    "k1",
    "k2",
  ]);
  expect(
    names()
      .filter((n) => /open|theirs|closed|broken/.test(n))
      .sort(),
  ).toEqual(["agentes.outbox.open", "agentes.outbox.theirs"]);
  // Taken once: a second look finds nothing new.
  expect(await adoptLeftOutboxes(qc, "u1")).toBe(0);
  expect(outbox.size).toBe(2);
});

test("signing out forgets them", () => {
  left("closed", msg("k1"));
  forgetLeftOutboxes();
  expect(names()).toEqual([]);
});
