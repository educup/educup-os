import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import {
  type ApiClient,
  cacheMessage,
  flushOutbox,
  keys,
  type Message,
  outbox,
  postMessageMutation,
} from "../src/index";

/** The server's copy of a message sent as `clientId`, written `ms` on its own clock. */
const real = (clientId: string, ms: number): Message => ({
  id: `real-${clientId}`,
  channelId: "c1",
  threadId: null,
  author: { type: "person", id: "me" },
  body: clientId,
  mentionedAgentIds: [],
  agentRunId: null,
  meta: { clientId },
  clientId,
  createdAt: new Date(ms).toISOString(),
});

/** Two messages sent one right after the other, whose copies come when the test says; the order shown at every change. */
function two(skew: number) {
  const qc = new QueryClient();
  const answers = new Map<string, (m: Message) => void>();
  const api = {
    chat: {
      post: (_org: string, _channel: string, input: { clientId: string }) =>
        new Promise<Message>((ok) => answers.set(input.clientId, ok)),
    },
  } as unknown as ApiClient;
  const key = keys.messages("o1", "c1");
  const now = Date.now() - skew;
  qc.setQueryData(key, [{ ...real("before", now - 60_000), clientId: null }]);
  const orders: string[] = [];
  const posted = () => [...answers.keys()];
  qc.getQueryCache().subscribe(() => {
    const order = (qc.getQueryData<Message[]>(key) ?? []).map((m) => m.body).join(" ");
    if (orders.at(-1) !== order) orders.push(order);
  });
  const send = (clientId: string) =>
    void qc
      .getMutationCache()
      .build(qc, postMessageMutation(api, qc, "o1", "c1", { me: { id: "me" } }))
      .execute({ body: clientId, clientId, threadId: null })
      .catch(() => {});
  send("one");
  send("two");
  const copy = { one: real("one", now + 100), two: real("two", now + 150) };
  return {
    orders,
    posted,
    answer: async (id: "one" | "two") => {
      answers.get(id)?.(copy[id]);
      await new Promise((r) => setTimeout(r, 0));
    },
    heard: (id: "one" | "two") => cacheMessage(qc, "o1", copy[id]),
    list: () => (qc.getQueryData<Message[]>(key) ?? []).map((m) => `${m.body}${m.local ? "…" : ""}`),
  };
}

describe("two messages sent one after the other stay in that order at every moment, each once", () => {
  for (const [clock, skew] of [
    ["with this device's clock right", 0],
    ["with it a minute ahead of the server's", 60_000],
    ["with it a minute behind", -60_000],
  ] as const)
    test(clock, async () => {
      const s = two(skew);
      expect(s.list()).toEqual(["before", "one…", "two…"]);
      // The second one leaves once the server has the first: it can't get there before it.
      expect(s.posted()).toEqual(["one"]);
      s.heard("one");
      expect(s.posted()).toEqual(["one"]);
      await s.answer("one");
      expect(s.posted()).toEqual(["one", "two"]);
      s.heard("two");
      await s.answer("two");
      expect(s.list()).toEqual(["before", "one", "two"]);
      expect(s.orders.filter((o) => o.includes("two"))).toEqual(["before one two"]);
    });

  test("a message's own request leaves in the tick it is sent, and each gets its own answer from one sender", async () => {
    const qc = new QueryClient();
    const posted: string[] = [];
    const api = {
      chat: {
        post: async (_org: string, channel: string, { clientId }: { clientId: string }) => {
          posted.push(clientId);
          return { ...real(clientId, Date.now()), channelId: channel };
        },
      },
    } as unknown as ApiClient;
    // One set of options for both, as an observer has.
    const options = postMessageMutation(api, qc, "o1", "c1", { me: { id: "me" } });
    const send = (clientId: string) =>
      qc.getMutationCache().build(qc, options).execute({ body: clientId, clientId, threadId: null });
    const both = [send("one"), send("two")];
    expect(posted).toEqual(["one"]);
    expect((await Promise.all(both)).map((m) => m.clientId)).toEqual(["one", "two"]);
    expect(posted).toEqual(["one", "two"]);
  });

  test("behind one the server doesn't answer, the second goes after a moment", async () => {
    const s = two(0);
    await new Promise((r) => setTimeout(r, 1100));
    expect(s.posted()).toEqual(["one", "two"]);
  });
});

test("what waited for the connection goes before what is written once it is back, each once", async () => {
  const qc = new QueryClient();
  qc.setQueryData(keys.me, { user: { id: "me" } });
  const posted: string[] = [];
  const api = {
    chat: {
      post: async (_org: string, _channel: string, { clientId }: { clientId: string }) => {
        posted.push(clientId);
        return real(clientId, Date.now() + posted.length);
      },
    },
  } as unknown as ApiClient;
  const waited = { ...real("waited", Date.now()), id: "local-waited", local: "failed" as const };
  qc.setQueryData(keys.messages("o1", "c1"), [waited]);
  outbox.add("o1", waited);
  await qc
    .getMutationCache()
    .build(qc, postMessageMutation(api, qc, "o1", "c1", { me: { id: "me" } }))
    .execute({ body: "new", clientId: "new", threadId: null });
  expect(posted).toEqual(["waited", "new"]);
  expect(outbox.size).toBe(0);
  expect(qc.getQueryData<Message[]>(keys.messages("o1", "c1"))?.map((m) => m.body)).toEqual(["waited", "new"]);
});

test("the first of two fails on a blip: it goes again before the second leaves, never after it", async () => {
  const qc = new QueryClient();
  qc.setQueryData(keys.me, { user: { id: "me" } });
  qc.setQueryData(keys.messages("o1", "c1"), []);
  const posted: string[] = [];
  const keptAtPost: boolean[] = [];
  let kept = "";
  const stop = outbox.keep(qc, {
    read: () => null,
    write: (value) => {
      kept = value;
    },
  });
  const api = {
    chat: {
      post: async (_org: string, _channel: string, { clientId }: { clientId: string }) => {
        posted.push(clientId);
        keptAtPost.push(kept.includes(`"${clientId}"`));
        const blip = posted.length === 1;
        await new Promise((r) => setTimeout(r, 5));
        if (blip) throw new TypeError("Failed to fetch");
        return real(clientId, Date.now() + posted.length);
      },
    },
  } as unknown as ApiClient;
  const send = (clientId: string) =>
    qc
      .getMutationCache()
      .build(qc, postMessageMutation(api, qc, "o1", "c1", { me: { id: "me" } }))
      .execute({ body: clientId, clientId, threadId: null })
      .catch(() => {});
  await Promise.all([send("one"), send("two")]);
  expect(posted).toEqual(["one", "one", "two"]);
  // On the device before it leaves: a page closed right after the key sends it when it is back.
  expect(keptAtPost).toEqual([true, true, true]);
  const list = qc.getQueryData<Message[]>(keys.messages("o1", "c1"));
  expect(list?.map((m) => `${m.body}${m.local ?? ""}`)).toEqual(["one", "two"]);
  expect(outbox.size).toBe(0);
  expect(kept).toBe("[]");
  stop();
});

test("two that waited for the connection go out one by one and never change places, nor with what came meanwhile", async () => {
  const qc = new QueryClient();
  qc.setQueryData(keys.me, { user: { id: "me" } });
  const written = Date.now() - 60_000;
  const wait = (clientId: string, ms: number): Message => ({
    ...real(clientId, ms),
    id: `local-${clientId}`,
    local: "failed",
  });
  const key = keys.messages("o1", "c1");
  // Said by someone else while I was away, and read as I came back.
  qc.setQueryData(key, [wait("one", written), wait("two", written + 50)]);
  cacheMessage(qc, "o1", { ...real("theirs", written + 20_000), author: { type: "person", id: "rui" } });
  for (const [id, ms] of [
    ["one", written],
    ["two", written + 50],
  ] as const)
    outbox.add("o1", wait(id, ms));
  const orders: string[] = [];
  const look = () => {
    const order = (qc.getQueryData<Message[]>(key) ?? []).map((m) => m.body).join(" ");
    if (orders.at(-1) !== order) orders.push(order);
  };
  look();
  qc.getQueryCache().subscribe(look);
  const api = {
    chat: {
      post: async (_org: string, _channel: string, { clientId }: { clientId: string }) => {
        await new Promise((r) => setTimeout(r, 5));
        return real(clientId, Date.now());
      },
    },
  } as unknown as ApiClient;
  await flushOutbox(api, qc, "o1");
  expect(orders).toEqual(["theirs one two"]);
});
