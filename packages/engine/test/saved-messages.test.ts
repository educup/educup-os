import { afterEach, expect, test } from "bun:test";
import { type RealtimeEvent, userTopic } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  addChannelMember,
  deleteMessage,
  drainOutbox,
  insertMessage,
  keepMessage,
  keptStates,
  listMembers,
  listNotifications,
  listSavedMessages,
  NotFoundError,
  openDm,
  postPersonMessage,
  renderPush,
  setNoticePref,
  tellMessageReminders,
  ValidationError,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const HOUR = 3_600_000;
const at = (ms: number) => new Date(Date.now() + ms);
const deps = (now?: Date) => ({ db: f.db, pubsub: f.pubsub, ...(now ? { now: () => now } : {}) });

/** Ana (the owner), Bia and Caio in #general. */
async function team() {
  f = await setup();
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  const caio = await addMember(f.db, f.org.id, "member", "caio");
  await listMembers(f.db, f.org.id);
  for (const u of [bia, caio]) await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: u.id });
  return { bia, caio };
}
const post = async (userId: string, body: string, channelId = f.general.id, threadId?: string) => {
  const m = await postPersonMessage(deps(), userId, f.org.id, channelId, { body, threadId });
  await drainOutbox(f.db, f.handlers);
  return m;
};
const saved = async (userId: string) => (await listSavedMessages(f.db, userId, f.org.id)).items;
const inbox = async (userId: string) => (await listNotifications(deps(), userId, f.org.id)).items;
const reminders = async (userId: string) => (await inbox(userId)).filter((n) => n.kind === "message_reminder");
const hear = (userId: string) => {
  const events: RealtimeEvent[] = [];
  f.pubsub.subscribe(userTopic(f.org.id, userId), (e) => events.push(e));
  return events;
};

test("anyone saves a message two others wrote to each other, and nobody else knows", async () => {
  const { bia, caio } = await team();
  const m = await post(bia.id, "@caio can you look at the invoice?");
  const [toBia, toCaio, toMe] = [hear(bia.id), hear(caio.id), hear(f.owner.id)];
  await keepMessage(deps(), f.owner.id, f.org.id, m.id, { saved: true });
  expect(await saved(f.owner.id)).toMatchObject([
    { messageId: m.id, channelId: f.general.id, saved: true, remindAt: null, author: { type: "person", id: bia.id } },
  ]);
  expect((await saved(f.owner.id))[0]?.text).toContain("look at the invoice");
  for (const other of [bia, caio]) {
    expect(await saved(other.id)).toEqual([]);
    expect(await keptStates(f.db, other.id, f.org.id)).toEqual([]);
  }
  expect([toBia, toCaio]).toEqual([[], []]);
  // My other devices read the list again; what they hear says nothing of the message.
  expect(toMe).toMatchObject([{ type: "saved_messages.changed" }]);
  expect(JSON.stringify(toMe)).not.toContain(m.id);
  // Again, it is one; let go, it is none.
  await keepMessage(deps(), f.owner.id, f.org.id, m.id, { saved: true });
  expect(await saved(f.owner.id)).toHaveLength(1);
  await keepMessage(deps(), f.owner.id, f.org.id, m.id, { saved: false });
  expect(await saved(f.owner.id)).toEqual([]);
  expect(await f.db.select().from(schema.savedMessages)).toEqual([]);
});

test("a reminder comes at its time, once, to who asked alone, over what they turned off", async () => {
  const { bia, caio } = await team();
  const m = await post(bia.id, "The budget is due on Friday");
  for (const id of ["mentions", "replies", "waiting"] as const)
    await setNoticePref(f.db, f.org.id, f.owner.id, id, false);
  const before = await inbox(caio.id);
  const said = await f.db.$count(schema.messages);
  await keepMessage(deps(), f.owner.id, f.org.id, m.id, { remindAt: at(HOUR) });
  expect(await tellMessageReminders(deps(at(HOUR / 2)))).toBe(0);
  const heard = hear(f.owner.id);
  expect(await tellMessageReminders(deps(at(HOUR + 1000)))).toBe(1);
  expect(await tellMessageReminders(deps(at(HOUR + 2000)))).toBe(0);
  expect(await reminders(f.owner.id)).toMatchObject([
    {
      actors: [{ type: "user", id: bia.id }],
      source: { messageId: m.id, channelId: f.general.id },
      latest: { text: "The budget is due on Friday" },
    },
  ]);
  expect(heard).toContainEqual(expect.objectContaining({ type: "notification.upserted", alert: true }));
  // Nothing was written in the conversation, nor told to anyone else.
  expect(await f.db.$count(schema.messages)).toBe(said);
  expect(await inbox(caio.id)).toEqual(before);
  expect(await reminders(bia.id)).toEqual([]);
  // Only its reminder kept it here.
  expect(await keptStates(f.db, f.owner.id, f.org.id)).toEqual([]);
});

test("saved and reminded are apart: the reminder told, it stays saved; moved, only the last time counts", async () => {
  const { bia } = await team();
  const m = await post(bia.id, "Draft of the course");
  await keepMessage(deps(), f.owner.id, f.org.id, m.id, { saved: true, remindAt: at(HOUR) });
  await keepMessage(deps(), f.owner.id, f.org.id, m.id, { remindAt: at(3 * HOUR) });
  expect(await tellMessageReminders(deps(at(2 * HOUR)))).toBe(0);
  expect(await tellMessageReminders(deps(at(4 * HOUR)))).toBe(1);
  expect(await keptStates(f.db, f.owner.id, f.org.id)).toEqual([{ messageId: m.id, saved: true, remindAt: null }]);
  // Let go of with a reminder waiting, the reminder still comes.
  await keepMessage(deps(), f.owner.id, f.org.id, m.id, { remindAt: at(5 * HOUR) });
  await keepMessage(deps(), f.owner.id, f.org.id, m.id, { saved: false });
  expect((await keptStates(f.db, f.owner.id, f.org.id))[0]).toMatchObject({ saved: false });
  expect(await tellMessageReminders(deps(at(6 * HOUR)))).toBe(1);
  expect(await reminders(f.owner.id)).toHaveLength(2);
});

test("a server that stopped after telling it tells it once", async () => {
  const { bia } = await team();
  const m = await post(bia.id, "Once");
  const when = at(HOUR);
  await keepMessage(deps(), f.owner.id, f.org.id, m.id, { remindAt: when });
  await tellMessageReminders(deps(at(2 * HOUR)));
  await f.db
    .insert(schema.savedMessages)
    .values({ orgId: f.org.id, userId: f.owner.id, channelId: f.general.id, messageId: m.id, remindAt: when });
  await tellMessageReminders(deps(at(2 * HOUR)));
  expect(await reminders(f.owner.id)).toHaveLength(1);
});

test("my own message reminds me too", async () => {
  await team();
  const m = await post(f.owner.id, "I'll send the files tonight");
  await keepMessage(deps(), f.owner.id, f.org.id, m.id, { remindAt: at(HOUR) });
  await tellMessageReminders(deps(at(2 * HOUR)));
  expect(await reminders(f.owner.id)).toMatchObject([{ actors: [], latest: { text: "I'll send the files tonight" } }]);
});

test("what they can't read is never kept, shown nor reminded of, and can still be let go of", async () => {
  const { bia, caio } = await team();
  const dm = await openDm(f.db, bia.id, f.org.id, { userId: caio.id });
  const secret = await post(bia.id, "Between us two", dm.id);
  await expect(keepMessage(deps(), f.owner.id, f.org.id, secret.id, { saved: true })).rejects.toBeInstanceOf(
    NotFoundError,
  );
  await expect(keepMessage(deps(), f.owner.id, f.org.id, secret.id, { remindAt: at(HOUR) })).rejects.toBeInstanceOf(
    NotFoundError,
  );

  // Bia saves one, then is taken out of the conversation.
  const m = await post(caio.id, "In general");
  await keepMessage(deps(), bia.id, f.org.id, m.id, { saved: true, remindAt: at(HOUR) });
  await f.db
    .delete(schema.channelMembers)
    .where(and(eq(schema.channelMembers.channelId, f.general.id), eq(schema.channelMembers.userId, bia.id)));
  expect(await saved(bia.id)).toEqual([]);
  expect(await tellMessageReminders(deps(at(2 * HOUR)))).toBe(0);
  expect(await reminders(bia.id)).toEqual([]);
  expect(await keepMessage(deps(), bia.id, f.org.id, m.id, { saved: false })).toMatchObject({ saved: false });

  // A deleted one says nothing more.
  const gone = await post(caio.id, "Deleted later");
  await keepMessage(deps(), f.owner.id, f.org.id, gone.id, { saved: true, remindAt: at(HOUR) });
  await deleteMessage(deps(), caio.id, f.org.id, gone.id);
  expect(await keptStates(f.db, f.owner.id, f.org.id)).toEqual([]);
  expect(await saved(f.owner.id)).toEqual([]);
  expect(await tellMessageReminders(deps(at(2 * HOUR)))).toBe(0);
});

test("a message held to who was there is not for who joined later", async () => {
  const { bia, caio } = await team();
  const held = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: bia.id },
    body: "Held",
    audience: [bia.id, caio.id, f.owner.id],
  });
  const later = await addMember(f.db, f.org.id, "member", "later");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: later.id });
  await expect(keepMessage(deps(), later.id, f.org.id, held.id, { saved: true })).rejects.toBeInstanceOf(NotFoundError);
  await keepMessage(deps(), f.owner.id, f.org.id, held.id, { saved: true });
  expect(await saved(f.owner.id)).toHaveLength(1);
});

test("a time in the past or over a year away is refused; pages follow each other", async () => {
  const { bia } = await team();
  const m = await post(bia.id, "When");
  for (const when of [at(-1000), at(366 * 24 * HOUR), new Date(Number.NaN)])
    await expect(keepMessage(deps(), f.owner.id, f.org.id, m.id, { remindAt: when })).rejects.toBeInstanceOf(
      ValidationError,
    );
  for (const [i, body] of ["one", "two", "three"].entries())
    await keepMessage(deps(at(i * 1000)), f.owner.id, f.org.id, (await post(bia.id, body)).id, { saved: true });
  const first = await listSavedMessages(f.db, f.owner.id, f.org.id, { limit: 2 });
  expect(first.items.map((i) => i.text)).toEqual(["three", "two"]);
  const rest = await listSavedMessages(f.db, f.owner.id, f.org.id, { limit: 2, cursor: first.nextCursor });
  expect([rest.items.map((i) => i.text), rest.nextCursor]).toEqual([["one"], null]);
});

test("from one source: a conversation, a thread, everyone or one person, the pages of it alone", async () => {
  const { bia, caio } = await team();
  const dm = await openDm(f.db, bia.id, f.org.id, { userId: caio.id });
  const root = await post(caio.id, "in general");
  const reply = await post(bia.id, "in its thread", f.general.id, root.id);
  const private_ = await post(caio.id, "in private", dm.id);
  const said = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
    body: "from the agent",
  });
  for (const m of [root, reply, private_, said]) await keepMessage(deps(), bia.id, f.org.id, m.id, { saved: true });
  const from = async (scope: string, limit?: number) =>
    (await listSavedMessages(f.db, bia.id, f.org.id, { scope, limit })).items.map((m) => m.text).sort();
  expect(await from(`channel:${dm.id}`)).toEqual(["in private"]);
  expect(await from("threads")).toEqual(["in its thread"]);
  expect(await from("user")).toEqual(["in general", "in its thread", "in private"]);
  expect(await from(`user:${caio.id}`)).toEqual(["in general", "in private"]);
  expect(await from("agent")).toEqual(["from the agent"]);
  expect(await from(`agent:${f.agent.id}`)).toEqual(["from the agent"]);
  expect(await from("agent:nobody")).toEqual([]);
  // Narrowed before it is cut in pages: the first page of one is full of them.
  const first = await listSavedMessages(f.db, bia.id, f.org.id, { scope: `user:${caio.id}`, limit: 1 });
  const next = await listSavedMessages(f.db, bia.id, f.org.id, {
    scope: `user:${caio.id}`,
    limit: 1,
    cursor: first.nextCursor,
  });
  expect([first.items[0]?.text, next.items[0]?.text, next.nextCursor]).toEqual(["in private", "in general", null]);
});

test("the push says it is a reminder and whose words they are", () => {
  const push = (actorName: string | null) =>
    renderPush("es", { kind: "message_reminder", actorName, actorType: "user", text: "La factura" } as never);
  expect(push("Bia")).toEqual({ title: "Recordatorio", body: "Bia: La factura" });
  expect(push(null)).toEqual({ title: "Recordatorio", body: "La factura" });
});
