import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { channelQuiet, createAgent, insertMessage, NEW_AGENT_DEFAULTS } from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);
const quiet = (userId = f.owner.id) => channelQuiet(f.db, userId, f.org.id, f.general.id);
/** A message written `minutes` ago. */
async function said(minutes: number) {
  const message = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "hi",
  });
  await f.db
    .update(schema.messages)
    .set({ createdAt: minutesAgo(minutes) })
    .where(eq(schema.messages.id, message.id));
  return message;
}
async function run(agentId: string, messageId: string) {
  const [row] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId,
      channelId: f.general.id,
      threadRootId: messageId,
      triggerMessageId: messageId,
      trigger: "mention",
      hop: 1,
      status: "running",
    })
    .returning();
  return row?.id as string;
}

test("a conversation is quiet once nothing was written, edited or deleted in it for a minute", async () => {
  f = await setup();
  expect(await quiet()).toBe(true);
  const old = await said(2);
  expect(await quiet()).toBe(true);
  const change = (set: Partial<typeof schema.messages.$inferInsert>) =>
    f.db.update(schema.messages).set(set).where(eq(schema.messages.id, old.id));
  await change({ editedAt: new Date() });
  expect(await quiet()).toBe(false);
  await change({ editedAt: minutesAgo(1.5) });
  expect(await quiet()).toBe(true);
  await change({ deletedAt: new Date() });
  expect(await quiet()).toBe(false);
  await change({ deletedAt: minutesAgo(1.5) });
  await said(0.5);
  expect(await quiet()).toBe(false);
});

test("nor while an agent works or waits there, nor right after; a colleague's personal agent says nothing to others", async () => {
  f = await setup();
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  const asked = await said(5);
  let id = await run(f.agent.id, asked.id);
  const set = (values: Partial<typeof schema.agentRuns.$inferInsert>) =>
    f.db.update(schema.agentRuns).set(values).where(eq(schema.agentRuns.id, id));
  expect(await quiet()).toBe(false);
  await set({ status: "waiting_input" });
  expect(await quiet()).toBe(false);
  await set({ status: "done", finishedAt: minutesAgo(2) });
  expect(await quiet()).toBe(true);

  const own = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Own", handle: "own", scope: "personal" },
    NEW_AGENT_DEFAULTS,
  );
  id = await run(own.id, asked.id);
  expect([await quiet(), await quiet(bia.id)]).toEqual([false, true]);
  await set({ status: "done", finishedAt: new Date() });
  expect([await quiet(), await quiet(bia.id)]).toEqual([false, true]);
  await set({ finishedAt: minutesAgo(2) });
  expect(await quiet()).toBe(true);
});

test("nor right after a reaction, except to whoever may not see it", async () => {
  f = await setup();
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  const old = await said(2);
  await f.db.insert(schema.messageReactions).values({
    orgId: f.org.id,
    messageId: old.id,
    agentId: f.agent.id,
    reaction: "👀",
    audience: [f.owner.id],
  });
  expect([await quiet(), await quiet(bia.id)]).toEqual([false, true]);
  await f.db.update(schema.messageReactions).set({ audience: null });
  expect(await quiet(bia.id)).toBe(false);
  await f.db.update(schema.messageReactions).set({ createdAt: minutesAgo(2) });
  expect(await quiet(bia.id)).toBe(true);
});
