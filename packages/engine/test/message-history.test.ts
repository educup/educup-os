import { afterEach, beforeEach, expect, test } from "bun:test";
import { channelTopic } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  acknowledgeMessages,
  addReceiptSummaries,
  type ChannelEvent,
  channelActivityForViewers,
  createAgent,
  createWikiPage,
  deleteMessage,
  insertMessage,
  messageHistory,
  messageReceiptSetting,
  messageView,
  requestReset,
  resetWorkspace,
  reviseMessage,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
beforeEach(async () => {
  f = await setup();
});
afterEach(() => f.close());
async function seed() {
  const orgId = f.org.id;
  const channelId = f.general.id;
  const reader = await addMember(f.db, orgId, "member", "Mara");
  await f.db.insert(schema.channelMembers).values({ orgId, channelId, userId: reader.id });
  const m = await insertMessage(f.db, {
    orgId,
    channelId,
    author: { type: "person", userId: f.owner.id },
    body: "First",
  });
  const ack = { id: m.id, version: m.createdAt.toISOString(), read: true };
  const edit = { body: "Second", version: ack.version, attachments: [], notify: false };
  return { orgId, channelId, reader, m, ack, edit };
}

test("delivery, first read, repeat and revision stay independent", async () => {
  const { orgId, channelId, reader, m, ack, edit } = await seed();
  const info = () => messageHistory(f.db, f.owner.id, orgId, m.id);
  await acknowledgeMessages(f, reader.id, orgId, channelId, [{ ...ack, read: false }]);
  expect((await info()).versions[0]?.readers[0]?.readAt).toBeNull();
  await acknowledgeMessages(f, reader.id, orgId, channelId, [ack, ack]);
  const first = (await info()).versions[0]?.readers[0]?.readAt;
  expect(first).toBeTruthy();
  const row = messageView(m);
  await addReceiptSummaries(f.db, f.owner.id, orgId, [row]);
  expect(row.delivery?.readCount).toBe(1);
  await acknowledgeMessages(f, reader.id, orgId, channelId, [ack]);
  expect((await info()).versions[0]?.readers[0]?.readAt).toBe(first);
  const changed = await reviseMessage(f, f.owner.id, orgId, m.id, edit);
  expect(changed.editedAt).toBeTruthy();
  await acknowledgeMessages(f, reader.id, orgId, channelId, [ack]);
  const versions = (await info()).versions;
  expect(versions.map((v) => v.body)).toEqual(["First", null]);
  expect(versions[1]?.readers[0]?.readAt).toBeNull();
  await expect(reviseMessage(f, f.owner.id, orgId, m.id, edit)).rejects.toThrow("Message changed");
  await deleteMessage(f, f.owner.id, orgId, m.id);
  expect(
    await f.db.select().from(schema.messageVersions).where(eq(schema.messageVersions.messageId, m.id)),
  ).toHaveLength(0);
  expect(
    await f.db.select().from(schema.messageReceipts).where(eq(schema.messageReceipts.messageId, m.id)),
  ).toHaveLength(0);
});
test("only author edits, administrator controls receipts and revoked readers disappear", async () => {
  const { orgId, channelId, reader, m, ack, edit } = await seed();
  await expect(reviseMessage(f, reader.id, orgId, m.id, edit)).rejects.toThrow();
  await expect(messageReceiptSetting(f.db, reader.id, orgId, false)).rejects.toThrow();
  await messageReceiptSetting(f.db, f.owner.id, orgId, false);
  await acknowledgeMessages(f, reader.id, orgId, channelId, [ack]);
  await messageReceiptSetting(f.db, f.owner.id, orgId, true);
  expect((await messageHistory(f.db, f.owner.id, orgId, m.id)).versions[0]?.readers[0]?.readAt).toBeNull();
  await f.db
    .delete(schema.channelMembers)
    .where(and(eq(schema.channelMembers.channelId, channelId), eq(schema.channelMembers.userId, reader.id)));
  await expect(messageHistory(f.db, reader.id, orgId, m.id)).rejects.toThrow();
  expect((await messageHistory(f.db, f.owner.id, orgId, m.id)).versions[0]?.readers).toHaveLength(0);
});

test("two clients revising one version cannot overwrite one another", async () => {
  const { orgId, m, edit } = await seed();
  const results = await Promise.allSettled(
    ["One", "Two"].map((body) => reviseMessage(f, f.owner.id, orgId, m.id, { ...edit, body })),
  );
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect((await messageHistory(f.db, f.owner.id, orgId, m.id)).versions).toHaveLength(2);
});

test("a later member cannot access or acknowledge an earlier revision", async () => {
  const { orgId, channelId, m, ack, edit } = await seed();
  const later = await addMember(f.db, orgId, "member", "After");
  await f.db.insert(schema.channelMembers).values({ orgId, channelId, userId: later.id });
  await acknowledgeMessages(f, later.id, orgId, channelId, [ack]);
  expect((await messageHistory(f.db, later.id, orgId, m.id)).versions).toHaveLength(0);
  await reviseMessage(f, f.owner.id, orgId, m.id, edit);
  const history = await messageHistory(f.db, later.id, orgId, m.id);
  expect(history.versions).toHaveLength(1);
  expect(history.versions[0]?.body).toBeNull();
  expect(
    (await messageHistory(f.db, f.owner.id, orgId, m.id)).versions[0]?.readers.some((r) => r.userId === later.id),
  ).toBe(false);
});

test("a running native turn gets the correction once, no fresh invocations or replay", async () => {
  const { orgId, m, channelId, edit } = await seed();
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId,
      agentId: f.agent.id,
      channelId,
      threadRootId: m.id,
      triggerMessageId: m.id,
      trigger: "mention",
      hop: 1,
      status: "running",
    })
    .returning();
  if (!run) throw new Error("missing run");
  const saved = await reviseMessage(f, f.owner.id, orgId, m.id, edit);
  const [updated] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.id));
  expect(updated?.pendingMessageIds).toEqual([m.id]);
  const { renderSteered } = await import("../src/live-steer");
  const lines = await renderSteered(f.db, orgId, [m.id], { runId: run.id });
  expect(lines[0]?.text).toContain("Correction from");
  expect(lines[0]?.text).toContain(edit.body);
  await f.db
    .update(schema.agentRuns)
    .set({ status: "done", pendingMessageIds: [] })
    .where(eq(schema.agentRuns.id, run.id));
  await reviseMessage(f, f.owner.id, orgId, m.id, { ...edit, body: "Third", version: saved.editedAt ?? "" });
  const runs = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, m.id));
  expect(runs).toHaveLength(1);
  expect(runs[0]?.pendingMessageIds).toEqual([]);
});

test("workspace reset erases revisions and receipts but preserves the administrator's opt-out", async () => {
  const { orgId, channelId, reader, ack, m, edit } = await seed();
  await acknowledgeMessages(f, reader.id, orgId, channelId, [ack]);
  await reviseMessage(f, f.owner.id, orgId, m.id, edit);
  await messageReceiptSetting(f.db, f.owner.id, orgId, false);
  const versions = () => f.db.select().from(schema.messageVersions).where(eq(schema.messageVersions.messageId, m.id));
  const receipts = () => f.db.select().from(schema.messageReceipts).where(eq(schema.messageReceipts.messageId, m.id));
  expect(await versions()).toHaveLength(2);
  expect(await receipts()).toHaveLength(1);
  await requestReset(f.db, f.owner.id, orgId);
  expect(
    await resetWorkspace({ db: f.db, pubsub: f.pubsub, artifacts: f.artifactDeps, blobs: f.artifactDeps.blobs }, orgId),
  ).toBe(true);
  expect(await versions()).toHaveLength(0);
  expect(await receipts()).toHaveLength(0);
  expect(await messageReceiptSetting(f.db, f.owner.id, orgId)).toEqual({ enabled: false });
});

test("the event of a receipt tells each person the counts the message's own read shows them, and nobody else's", async () => {
  const { orgId, channelId, reader, m, ack } = await seed();
  // There since, but not when the message was written: nothing says to them who read it.
  const later = await addMember(f.db, orgId, "member", "After");
  await f.db.insert(schema.channelMembers).values({ orgId, channelId, userId: later.id });
  const newest = await addMember(f.db, orgId, "member", "Newest");
  const agents = await insertMessage(f.db, {
    orgId,
    channelId,
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
    body: "An agent's words",
  });
  const heard: ChannelEvent[] = [];
  const off = f.pubsub.subscribe(channelTopic(channelId), (event) => {
    heard.push(event as ChannelEvent);
  });
  const told = async (event: ChannelEvent | undefined, viewerId: string) =>
    (await channelActivityForViewers(f.db, orgId, event as ChannelEvent))(viewerId);
  const read = async (viewerId: string) => {
    const rows = [messageView(m), messageView(agents)];
    await addReceiptSummaries(f.db, viewerId, orgId, rows);
    return rows.flatMap((r) => (r.delivery ? [{ id: r.id, version: ack.version, delivery: r.delivery }] : []));
  };

  await acknowledgeMessages(f, reader.id, orgId, channelId, [
    { ...ack, read: false },
    { id: agents.id, version: agents.createdAt.toISOString(), read: true },
  ]);
  await acknowledgeMessages(f, reader.id, orgId, channelId, [ack]);
  expect(heard).toHaveLength(2);
  for (const event of heard)
    for (const viewer of [f.owner, reader, later]) {
      const shown = await told(event, viewer.id);
      expect(shown).toEqual({ type: "message.receipts", channelId, receipts: await read(viewer.id) });
    }
  expect(await read(f.owner.id)).toMatchObject([{ id: m.id, delivery: { readCount: 1 } }]);
  expect(await read(later.id)).toEqual([]);

  // Two in a row for the same people, then one for one person more: each is told of theirs.
  const two = [];
  for (const body of ["Before", "Still before", "After they came"]) {
    if (body === "After they came")
      await f.db.insert(schema.channelMembers).values({ orgId, channelId, userId: newest.id });
    two.push(await insertMessage(f.db, { orgId, channelId, author: { type: "person", userId: f.owner.id }, body }));
  }
  const ids = two.map((row) => row.id);
  const event = { type: "message.receipts" as const, channelId, messageIds: ids };
  const idsTold = async (viewerId: string) =>
    ((await told(event, viewerId)) as { receipts: { id: string }[] }).receipts.map((r) => r.id);
  expect(await idsTold(reader.id)).toEqual(ids);
  expect(await idsTold(newest.id)).toEqual(ids.slice(2));

  // Turned off since: no counts for anyone, as no read shows them.
  await messageReceiptSetting(f.db, f.owner.id, orgId, false);
  expect(await told({ ...(heard[1] as ChannelEvent) }, f.owner.id)).toEqual({
    type: "message.receipts",
    channelId,
    receipts: [],
  });
  // From a process that says no ids: as it came, and the app reads its conversation again.
  expect(await told({ type: "message.receipts", channelId }, f.owner.id)).toEqual({
    type: "message.receipts",
    channelId,
  });
  off();
});

test("an edit tells the message it made, its words as quotes and lists say them, and whether others changed", async () => {
  const { orgId, channelId, m, edit } = await seed();
  const heard: Extract<ChannelEvent, { type: "message.revised" }>[] = [];
  const off = f.pubsub.subscribe(channelTopic(channelId), (event) => {
    const e = event as ChannelEvent;
    if (e.type === "message.revised") heard.push(e);
  });
  const saved = await reviseMessage(f, f.owner.id, orgId, m.id, { ...edit, body: "Second **words**" });
  await Bun.sleep(1);
  expect(heard).toHaveLength(1);
  expect(heard[0]).toMatchObject({
    channelId,
    messageId: m.id,
    message: { id: m.id, body: "Second **words**", editedAt: saved.editedAt },
    excerpt: "Second words",
    line: { preview: "Second words" },
  });
  expect(heard[0]?.more).toBeUndefined();
  // Too large for the event: the conversation alone, which the apps read again.
  await reviseMessage(f, f.owner.id, orgId, m.id, {
    ...edit,
    body: "word ".repeat(1500).trim(),
    version: saved.editedAt ?? "",
  });
  await Bun.sleep(1);
  off();
  expect(heard[1]).toEqual({ type: "message.revised", channelId });
});

test("an edit tells which wiki pages its new words link to, as a new message does", async () => {
  const { orgId, m, edit } = await seed();
  await createWikiPage({ db: f.db } as never, { type: "person", userId: f.owner.id }, orgId, {
    title: "Deploy",
    body: "How it goes out.",
  });
  const saved = await reviseMessage(f, f.owner.id, orgId, m.id, { ...edit, body: "See [[Deploy]] first" });
  expect(saved.meta.wikiLinks).toMatchObject([{ slug: "deploy", exists: true }]);
});

test("an edit is told to each person as the message was: no run of another person's agent, no words outside its audience", async () => {
  const { orgId, channelId, reader, m } = await seed();
  const mine = await createAgent(
    f.db,
    f.owner.id,
    orgId,
    { name: "Mine", handle: "mine", scope: "personal" },
    { model: "claude-sonnet-5-5" },
  );
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId,
      agentId: mine.id,
      channelId,
      threadRootId: m.id,
      triggerMessageId: m.id,
      status: "done",
      trigger: "mention",
      hop: 0,
    } as never)
    .returning();
  const message = { ...messageView(m), body: "Second", meta: { steeredRunIds: [run?.id] } };
  const event = { type: "message.revised", channelId, messageId: m.id, message, excerpt: "Second" } as ChannelEvent;
  const told = async (viewerId: string) => (await channelActivityForViewers(f.db, orgId, event))(viewerId);
  expect(await told(f.owner.id)).toMatchObject({ message: { body: "Second", meta: { steeredRunIds: [run?.id] } } });
  expect(await told(reader.id)).toMatchObject({ message: { body: "Second", meta: {} } });
  expect(JSON.stringify(await told(reader.id))).not.toContain(run?.id ?? "no run");
  // Held to an audience: who is outside it hears that the conversation changed, and reads what they may see.
  const held = await insertMessage(f.db, {
    orgId,
    channelId,
    author: { type: "person", userId: f.owner.id },
    body: "Held",
    audience: [f.owner.id, reader.id],
  });
  const later = await addMember(f.db, orgId, "member", "Later");
  await f.db.insert(schema.channelMembers).values({ orgId, channelId, userId: later.id });
  const kept = { ...event, messageId: held.id, message: messageView(held), excerpt: "Held" } as ChannelEvent;
  const toldHeld = async (viewerId: string) => (await channelActivityForViewers(f.db, orgId, kept))(viewerId);
  expect(await toldHeld(later.id)).toEqual({ type: "message.revised", channelId } as never);
  expect(await toldHeld(f.owner.id)).toMatchObject({ messageId: held.id });
});
