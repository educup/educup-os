import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { createAgent, getMessage, insertMessage, messageView, publishMessageCreated } from "../src";
import type { ChannelEvent } from "../src/events";
import { channelActivityForViewers } from "../src/personal-agents/activity";
import { setup } from "./fixtures";

/** Past what the pub/sub carries with an event (`INLINE_LIMIT`). */
const LONG = "a long answer, word by word. ".repeat(500);

let f: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => {
  f = await setup();
});
afterAll(() => f.close());

/** The message posted, and its event as the pub/sub carries it. */
async function posted(agentId: string | null, body: string, meta: Record<string, unknown> = {}) {
  const message = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: agentId
      ? { type: "agent", agentId, runId: null, hop: 0, stretchId: null }
      : { type: "person", userId: f.owner.id },
    body,
    meta,
  });
  const sent: ChannelEvent[] = [];
  const pubsub = {
    publish: async (_: string, e: unknown) => void sent.push(e as ChannelEvent),
    subscribe: () => () => {},
  };
  await publishMessageCreated(pubsub, messageView(message), { activity: false });
  const event = sent[0] as Extract<ChannelEvent, { type: "message.created" }>;
  return { message, event, view: await channelActivityForViewers(f.db, f.org.id, event) };
}

test("a message too big for its event reaches the sockets whole, as a short one does", async () => {
  for (const agentId of [null, f.agent.id]) {
    const { message, event, view } = await posted(agentId, LONG);
    expect(event.message).toBeUndefined();
    expect(view("someone-else")).toEqual({
      type: "message.created",
      channelId: f.general.id,
      messageId: message.id,
      message: messageView(message),
    });
    // One object for every reader: written as text once for all their sockets.
    expect(view("someone-else")).toBe(view(f.owner.id));
  }
});

test("a personal agent's long message keeps its rules: its card for its owner alone, its reply without its work", async () => {
  const personal = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Private", handle: "private-helper", scope: "personal" },
    { model: "claude-sonnet-5-5" },
  );
  const card = await posted(personal.id, LONG, { notice: { kind: "x" } });
  expect(card.event.message).toBeUndefined();
  expect(card.view("someone-else")).toBeNull();
  expect(card.view(f.owner.id)).not.toBeNull();
  const reply = await posted(personal.id, LONG, { sources: ["private"] });
  expect(reply.view("someone-else")).toMatchObject({ message: { body: LONG.trim(), meta: {} } });
  expect(reply.view(f.owner.id)).toMatchObject({ message: { meta: { sources: ["private"] } } });
});

test("a long message deleted before it goes out goes without its words", async () => {
  const { message, event } = await posted(null, LONG);
  await f.db.update(schema.messages).set({ deletedAt: new Date() }).where(eq(schema.messages.id, message.id));
  expect((await getMessage(f.db, f.org.id, message.id))?.deletedAt).toBeTruthy();
  expect((await channelActivityForViewers(f.db, f.org.id, event))(f.owner.id)).toEqual(event);
});
