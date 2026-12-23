import { afterEach, beforeEach, expect, test } from "bun:test";
import { and, eq, inArray, rowsOf, schema, sql } from "@agenteschat/db";
import { insertMessage } from "../src/messages";
import { AGENT_ONLY_NOTICES, QUIET_NOTICES, quietNoticeSql } from "../src/notices";
import { threadActivityDrift } from "../src/thread-activity";
import { listThreads } from "../src/threads";
import { addMember, type Fixture, setup } from "./fixtures";

const { messages, threadActivity, threads } = schema;
let f: Fixture;
beforeEach(async () => {
  f = await setup();
});
afterEach(async () => {
  try {
    expect(await threadActivityDrift(f.db)).toEqual([]);
  } finally {
    await f.close();
  }
});

const post = (body: string, threadId: string | null = null, meta: Record<string, unknown> = {}, agent = false) =>
  insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    threadId,
    author: agent
      ? { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null }
      : { type: "person", userId: f.owner.id },
    body,
    meta,
  });
const kept = async (rootId: string) => {
  const [row] = await f.db.select().from(threadActivity).where(eq(threadActivity.rootMessageId, rootId));
  return row && { n: row.replies + row.talks.length, last: row.lastReplyId, who: row.participants, at: row.lastAt };
};

test("a reply is counted as it lands, and one nobody hears of isn't", async () => {
  const root = await post("root");
  expect(await kept(root.id)).toBeUndefined();
  await post("hidden", root.id, { notice: { kind: "agent_note" } });
  expect(await kept(root.id)).toBeUndefined();
  const first = await post("one", root.id);
  const second = await post("two", root.id, {}, true);
  await post("sticker", root.id, { mediaAfter: second.id }, true);
  expect(await kept(root.id)).toEqual({
    n: 2,
    last: second.id,
    who: [`person:${f.owner.id}`, `agent:${f.agent.id}`],
    at: second.createdAt,
  });
  expect(first.id).not.toBe(second.id);
});

test("deleted, hidden, edited and moved replies", async () => {
  const [a, b] = [await post("a"), await post("b")];
  const replies = [await post("1", a.id), await post("2", a.id, {}, true), await post("3", a.id)];
  const [one, two, three] = replies as [typeof a, typeof a, typeof a];
  await f.db
    .update(messages)
    .set({ body: "edited", meta: { edited: true } })
    .where(eq(messages.id, one.id));
  expect((await kept(a.id))?.n).toBe(3);
  await f.db.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, three.id));
  expect(await kept(a.id)).toMatchObject({ n: 2, last: two.id });
  await f.db.update(messages).set({ deletedAt: null }).where(eq(messages.id, three.id));
  expect(await kept(a.id)).toMatchObject({ n: 3, last: three.id });
  // It turns into the sticker after another reply, which is none of its own.
  await f.db
    .update(messages)
    .set({ meta: { mediaAfter: one.id } })
    .where(eq(messages.id, two.id));
  expect(await kept(a.id)).toMatchObject({ n: 2, who: [`person:${f.owner.id}`] });
  await f.db
    .update(messages)
    .set({ threadId: b.id })
    .where(inArray(messages.id, [one.id, three.id]));
  expect(await kept(a.id)).toBeUndefined();
  expect(await kept(b.id)).toMatchObject({ n: 2, last: three.id });
  await f.db.delete(messages).where(eq(messages.id, three.id));
  expect(await kept(b.id)).toMatchObject({ n: 1, last: one.id });
  await f.db.update(messages).set({ threadId: null }).where(eq(messages.id, one.id));
  expect(await kept(b.id)).toBeUndefined();
});

test("several changes of one transaction count once, whatever their order, and none when it fails", async () => {
  const root = await post("root");
  const [one, two] = [await post("1", root.id), await post("2", root.id)];
  await f.db.transaction(async (tx) => {
    const values = (body: string) => ({
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: root.id,
      authorType: "person" as const,
      authorUserId: f.owner.id,
      body,
    });
    await tx.insert(messages).values(values("3"));
    await tx.delete(messages).where(eq(messages.id, one.id));
    await tx.insert(messages).values([values("4"), values("5")]);
    await tx.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, two.id));
    const [six] = await tx.insert(messages).values(values("6")).returning();
    await tx.delete(messages).where(eq(messages.id, six?.id ?? ""));
  });
  expect((await kept(root.id))?.n).toBe(3);
  await post("7", root.id);
  expect((await kept(root.id))?.n).toBe(4);
  const undone = f.db.transaction(async (tx) => {
    await tx.delete(messages).where(eq(messages.threadId, root.id));
    throw new Error("no");
  });
  expect(undone).rejects.toThrow("no");
  await undone.catch(() => {});
  expect((await kept(root.id))?.n).toBe(4);
});

test("the updates and the answer of one question, or of a hand-off's work, are one reply", async () => {
  const root = await post("root");
  const consultationId = Bun.randomUUIDv7();
  const answer = { notice: { kind: "consult_reply", refs: { consultationId } } };
  await post("answer", root.id, answer, true);
  await post("again", root.id, answer, true);
  // Work no question handed over: each of its messages is a reply.
  const work = Bun.randomUUIDv7();
  await post("update", root.id, { workUpdate: { id: work } }, true);
  const end = await post("end", root.id, { workEnd: { id: work } }, true);
  expect((await kept(root.id))?.n).toBe(3);
  await f.db.delete(messages).where(eq(messages.id, end.id));
  expect((await kept(root.id))?.n).toBe(2);
});

test("a thread with a state of its own is there with no reply, in its root's place", async () => {
  const root = await post("root");
  await f.db.insert(threads).values({ orgId: f.org.id, channelId: f.general.id, rootMessageId: root.id, title: "T" });
  expect(await kept(root.id)).toEqual({ n: 0, last: null, who: [], at: root.createdAt });
  const reply = await post("1", root.id);
  expect(await kept(root.id)).toMatchObject({ n: 1, at: reply.createdAt });
  await f.db.delete(messages).where(eq(messages.id, reply.id));
  expect(await kept(root.id)).toMatchObject({ n: 0, at: root.createdAt });
  await f.db.delete(threads).where(eq(threads.rootMessageId, root.id));
  expect(await kept(root.id)).toBeUndefined();
});

test("a root deleted, with a line left in its place or none, and a root that is a routine's", async () => {
  const facts = async (id: string) => {
    const [row] = await f.db.select().from(threadActivity).where(eq(threadActivity.rootMessageId, id));
    return row && [row.rootAuthor, row.rootRoutine, row.rootGone];
  };
  const root = await post("root");
  await post("1", root.id);
  expect(await facts(root.id)).toEqual([`person:${f.owner.id}`, false, false]);
  await f.db.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, root.id));
  expect((await facts(root.id))?.[2]).toBe(true);
  await f.db
    .update(messages)
    .set({ meta: { messageDeleted: true } })
    .where(eq(messages.id, root.id));
  expect((await facts(root.id))?.[2]).toBe(false);
  await f.db.delete(messages).where(eq(messages.id, root.id));
  expect((await facts(root.id))?.[2]).toBe(true);
  await f.db.delete(messages).where(eq(messages.threadId, root.id));
  const routine = await post("call", null, { routine: { id: Bun.randomUUIDv7() } });
  await post("1", routine.id, {}, true);
  expect(await facts(routine.id)).toEqual([`person:${f.owner.id}`, true, false]);
});

test("a list with fewer participants says how many there are, two people among them", async () => {
  const [ben, cleo] = [
    await addMember(f.db, f.org.id, "member", "ben"),
    await addMember(f.db, f.org.id, "member", "cleo"),
  ];
  const root = await post("root", null, {}, true);
  for (const author of [f.agent.id, ben.id, cleo.id])
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: root.id,
      author:
        author === f.agent.id
          ? { type: "agent", agentId: author, runId: null, hop: 0, stretchId: null }
          : { type: "person", userId: author },
      body: "1",
    });
  const list = async (people?: number) =>
    (await listThreads(f.db, f.owner.id, { orgId: f.org.id, channelId: f.general.id, people })).threads[0];
  const whole = await list();
  expect(whole?.participants.map((p) => p.id)).toEqual([f.agent.id, ben.id, cleo.id]);
  expect(whole && "participantCount" in whole).toBe(false);
  expect(await list(3)).toEqual({ ...whole, participantCount: 3 } as never);
  expect(await list(2)).toMatchObject({ participantCount: 3, participants: [{ id: ben.id }, { id: cleo.id }] });
});

test("messages given another time, in the same month's partition or another's", async () => {
  const root = await post("root");
  const [one, two] = [await post("1", root.id), await post("2", root.id, {}, true)];
  const move = (id: string, days: number) =>
    f.db
      .update(messages)
      .set({ createdAt: new Date(Date.now() - days * 86_400_000) })
      .where(eq(messages.id, id));
  for (const days of [0.01, 400]) {
    await move(two.id, days * 2);
    expect(await kept(root.id)).toMatchObject({ n: 2, last: one.id });
    await move(root.id, days * 3);
    expect(await threadActivityDrift(f.db)).toEqual([]);
    await move(one.id, days * 2.5);
    expect(await kept(root.id)).toMatchObject({ n: 2, last: two.id });
  }
});

test("a person who leaves the server, and a channel deleted with all of it", async () => {
  const ben = await addMember(f.db, f.org.id, "member", "ben");
  const root = await post("root");
  await post("1", root.id);
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    threadId: root.id,
    author: { type: "person", userId: ben.id },
    body: "2",
  });
  const theirs = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: ben.id },
    body: "ben's root",
  });
  await post("1", theirs.id);
  await f.db.delete(schema.users).where(eq(schema.users.id, ben.id));
  expect(await kept(root.id)).toMatchObject({ n: 2, who: [`person:${f.owner.id}`] });
  await f.db.transaction(async (tx) => {
    await tx.insert(messages).values({
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: root.id,
      authorType: "person",
      authorUserId: f.owner.id,
      body: "last words",
    });
    await tx
      .delete(schema.channels)
      .where(and(eq(schema.channels.orgId, f.org.id), eq(schema.channels.id, f.general.id)));
  });
  expect(await f.db.select().from(threadActivity)).toEqual([]);
});

test("the migration's fill counts what the triggers do", async () => {
  const [a, b, c] = [await post("a"), await post("b"), await post("c")];
  for (const [i, root] of [a, a, a, b].entries()) await post(`r${i}`, root.id, {}, i % 2 === 1);
  await post("quiet", c.id, { notice: { kind: "joined" } });
  await post("x", b.id, { notice: { kind: "consult_reply", refs: { consultationId: Bun.randomUUIDv7() } } }, true);
  await f.db.insert(threads).values({ orgId: f.org.id, channelId: f.general.id, rootMessageId: c.id });
  const read = () =>
    f.db
      .select({
        root: threadActivity.rootMessageId,
        replies: threadActivity.replies,
        talks: threadActivity.talks,
        last: threadActivity.lastReplyId,
        at: threadActivity.lastAt,
        who: threadActivity.participants,
        root_: sql<string>`(${threadActivity.rootAt}, ${threadActivity.rootAuthor}, ${threadActivity.rootRoutine}, ${threadActivity.rootGone})::text`,
      })
      .from(threadActivity)
      .orderBy(threadActivity.rootMessageId);
  const byTriggers = await read();
  expect(byTriggers).toHaveLength(3);
  await f.db.delete(threadActivity);
  await runFill();
  expect(await read()).toEqual(byTriggers);
  // Run again, or beside a server that posts, it leaves what is there.
  await runFill();
  expect(await read()).toEqual(byTriggers);
});

async function runFill() {
  const { runMigration } = await import("../../db/test/pglite");
  await runMigration(f.db, "thread_activity_fill");
}

test("the database and the engine agree on what a reply is", async () => {
  const kinds = [...AGENT_ONLY_NOTICES, ...QUIET_NOTICES, "consult_reply", "approval_decided", "made_up"];
  for (const kind of kinds) {
    const meta = JSON.stringify({ notice: { kind } });
    const [row] = rowsOf<{ same: boolean }>(
      await f.db.execute(
        sql`select (thread_reply_mark(${meta}::jsonb) is null) = ${quietNoticeSql(sql`${meta}::jsonb`)} as same`,
      ),
    );
    expect({ kind, same: row?.same }).toEqual({ kind, same: true });
  }
  const [def] = rowsOf<{ body: string }>(
    await f.db.execute(sql`select prosrc as body from pg_proc where proname = 'thread_reply_mark'`),
  );
  const listed = /IN \(([^)]*)\)/
    .exec(def?.body ?? "")?.[1]
    ?.split(", ")
    .map((k) => k.replaceAll("'", ""));
  // A new kind nobody hears of needs a migration that replaces the function and counts its threads again.
  expect(listed?.sort()).toEqual([...AGENT_ONLY_NOTICES, ...QUIET_NOTICES].sort());
});
