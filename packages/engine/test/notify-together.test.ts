import { afterEach, expect, test } from "bun:test";
import { type RealtimeEvent, userTopic } from "@agenteschat/adapters";
import { and, countQueries, eq, inArray, schema } from "@agenteschat/db";
import { insertMessage, notify, setNoticePref } from "../src";
import type { NotifyInput } from "../src/notifications";
import { addMember, type Fixture, setup } from "./fixtures";

/** Several people told of one event are written together (`storeForAll`): it must leave what one by one leaves. */
let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const { notifications } = schema;
type Event = Omit<NotifyInput, "orgId" | "userIds" | "groupKey"> & { groupKey?: string };

async function crowd(n: number) {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push((await addMember(f.db, f.org.id, "member", `person${i}`)).id);
  return ids;
}

const message = (body: string, threadId: string | null = null) =>
  insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    threadId,
    author: { type: "person", userId: f.owner.id },
    body,
  });

/** What each person has and heard, apart from ids and times, for a group. */
async function left(groupKey: string, ids: string[], heard: Map<string, RealtimeEvent[]>) {
  const rows = await f.db
    .select()
    .from(notifications)
    .where(and(eq(notifications.groupKey, groupKey), inArray(notifications.userId, ids)))
    .orderBy(notifications.createdAt);
  const pushes = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "push.send"));
  return ids.map((userId) => ({
    rows: rows
      .filter((r) => r.userId === userId)
      .map((r) => ({
        ...r,
        id: "",
        userId: "",
        groupKey: "",
        createdAt: null,
        updatedAt: null,
        readAt: Boolean(r.readAt),
        snoozedUntil: Boolean(r.snoozedUntil),
        pushed: pushes.filter((p) => p.payload.notificationId === r.id).length,
      })),
    heard: (heard.get(userId) ?? []).map((e) =>
      e.type === "notification.upserted"
        ? { type: e.type, alert: e.alert, count: (e.notification as { count: number }).count }
        : e,
    ),
  }));
}

test("several people told at once get what each gets alone: rows, merges, counts, events and pushes", async () => {
  f = await setup();
  const together = await crowd(5);
  const alone: string[] = [];
  for (let i = 0; i < 5; i++) alone.push((await addMember(f.db, f.org.id, "member", `alone${i}`)).id);
  const heard = new Map<string, RealtimeEvent[]>();
  for (const id of [...together, ...alone]) {
    const events: RealtimeEvent[] = [];
    heard.set(id, events);
    f.pubsub.subscribe(userTopic(f.org.id, id), (e) => events.push(e));
  }
  const root = await message("The plan for the release");
  // The second of each has a phone; the third hears only of mentions and requests.
  for (const ids of [together, alone]) {
    await f.db.insert(schema.pushDevices).values({
      userId: ids[1] as string,
      token: `token-${ids[1]}`,
      platform: "android",
      locale: "en",
    });
    await setNoticePref(f.db, f.org.id, ids[2] as string, "mentionsAndRequestsOnly", true);
    // The fifth was asked an approval that isn't theirs to decide: it never counts.
    await f.db.insert(notifications).values({
      orgId: f.org.id,
      userId: ids[4] as string,
      kind: "approval",
      waiting: true,
      groupKey: `approval:${ids[4]}`,
      source: { approvalId: crypto.randomUUID() },
    });
  }
  const tell = async (event: Event, group: string) => {
    const all = (ids: string[], userIds: string[]) =>
      notify(
        { db: f.db, pubsub: f.pubsub },
        { ...event, orgId: f.org.id, groupKey: `${group}:${ids === together}`, userIds },
      );
    await all(together, together);
    for (const id of alone) await all(alone, [id]);
  };
  const same = async (group: string) => {
    const [a, b] = [await left(`${group}:true`, together, heard), await left(`${group}:false`, alone, heard)];
    expect(a).toEqual(b);
    return a;
  };
  const reply = (id: string, text: string, actor: string): Event => ({
    kind: "thread_reply",
    actor: { type: "user", id: actor },
    source: { channelId: f.general.id, threadId: root.id, messageId: id, labelMessageId: root.id },
    latest: { text },
  });
  const first = await message("first", root.id);
  await tell(reply(first.id, "first", "someone"), "thread");
  // One read theirs, one snoozed it: the next event starts a row, or merges into the snoozed one.
  for (const [ids, set] of [
    [[together[0], alone[0]], { readAt: new Date() }],
    [[together[3], alone[3]], { snoozedUntil: new Date(Date.now() + 3_600_000) }],
  ] as const)
    await f.db
      .update(notifications)
      .set(set)
      .where(inArray(notifications.userId, [...ids] as string[]));
  const second = await message("second", root.id);
  await tell(reply(second.id, "second", "another"), "thread");
  const threads = await same("thread");
  expect(threads.map((p) => p.rows.map((r) => [r.count, r.readAt]))).toEqual([
    [
      [1, true],
      [1, false],
    ],
    [[2, false]],
    [[2, false]],
    [[2, false]],
    [[2, false]],
  ]);
  expect(threads[1]?.rows[0]).toMatchObject({
    priorMessageIds: [first.id],
    source: { label: "The plan for the release", messageId: second.id },
    actors: [
      { type: "user", id: "another" },
      { type: "user", id: "someone" },
    ],
  });
  // One row per event, and the same event again adds nothing.
  const mention: Event = {
    kind: "mention",
    actor: { type: "user", id: "someone" },
    source: { channelId: f.general.id, messageId: second.id },
    latest: { text: "hi" },
  };
  await tell(mention, "mention");
  await tell(mention, "mention");
  // Whoever has a phone gets it there, once.
  expect((await same("mention")).map((p) => p.rows.map((r) => r.pushed))).toEqual([[0], [1], [0], [0], [0]]);
  await tell({ ...mention, kind: "reaction", latest: { reaction: "🎉" } } as Event, "reaction");
  await tell({ ...mention, kind: "dm", latest: { text: "x", focusOnly: true } }, "focus");
  expect((await same("focus")).map((p) => p.rows.length)).toEqual([0, 0, 1, 0, 0]);
  await same("reaction");
});

test("a message deleted before it is told is told to nobody", async () => {
  f = await setup();
  const ids = await crowd(3);
  const gone = await message("gone");
  await f.db.update(schema.messages).set({ deletedAt: new Date() }).where(eq(schema.messages.id, gone.id));
  const views = await notify(
    { db: f.db, pubsub: f.pubsub },
    {
      orgId: f.org.id,
      userIds: ids,
      kind: "mention",
      groupKey: "gone",
      source: { channelId: f.general.id, messageId: gone.id },
      latest: { text: "gone" },
    },
  );
  expect(views).toEqual([]);
  expect(await f.db.select().from(notifications).where(eq(notifications.groupKey, "gone"))).toEqual([]);
});

test("telling twelve people takes as many statements as telling three", async () => {
  f = await setup();
  const ids = await crowd(12);
  const { id } = await message("hello");
  const tell = (userIds: string[], groupKey: string) =>
    countQueries(() =>
      notify(
        { db: f.db, pubsub: f.pubsub },
        {
          orgId: f.org.id,
          userIds,
          kind: "thread_reply",
          groupKey,
          source: { messageId: id },
          latest: { text: "hello" },
        },
      ),
    );
  const few = await tell(ids.slice(0, 3), "few");
  const many = await tell(ids, "many");
  expect(many.result).toHaveLength(12);
  expect(many.queries).toBe(few.queries);
  // Merging into what they have, too.
  expect((await tell(ids, "many")).queries).toBe((await tell(ids.slice(0, 3), "few")).queries);
});
