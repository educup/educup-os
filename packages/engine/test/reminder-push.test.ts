import { afterEach, expect, test } from "bun:test";
import {
  apnsRequest,
  createFakePushSender,
  createMemoryPresence,
  fcmMessage,
  type Presence,
} from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  addChannelMember,
  createIssue,
  createJobHandlers,
  deleteMessage,
  drainOutbox,
  keepMessage,
  listMembers,
  openFileConversation,
  openTaskConversation,
  PUSH_ACTIVE_DELAY_MS,
  postPersonMessage,
  registerPushDevice,
  setNoticePref,
  tellMessageReminders,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { makeLiveFile } from "./live-fixtures";

/** A reminder (ADR 0332) with the app closed: from its time coming to what Google and Apple are handed. */

let f: Fixture;
afterEach(async () => {
  const open = f as Fixture | undefined;
  f = undefined as unknown as Fixture;
  await open?.close();
});

const HOUR = 3_600_000;
const at = (ms: number) => new Date(Date.now() + ms);
const deps = (now?: Date) => ({ db: f.db, pubsub: f.pubsub, ...(now ? { now: () => now } : {}) });
const ANDROID = `ana-android:APA91b${"a".repeat(140)}`;
const IPHONE = "a1b0".repeat(16);

/** Ana (the owner) with an Android phone and an iPhone, and Bia, who writes to them in #general. */
async function phones(presence?: Presence) {
  f = await setup();
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await listMembers(f.db, f.org.id);
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  await f.db.update(schema.users).set({ locale: "es" }).where(eq(schema.users.id, f.owner.id));
  await registerPushDevice(f.db, f.owner.id, { token: ANDROID, platform: "android", locale: "es" });
  await registerPushDevice(f.db, f.owner.id, {
    token: IPHONE,
    platform: "ios",
    locale: "es",
    appId: "com.example.app",
  });
  const push = createFakePushSender();
  const handlers = createJobHandlers({ ...f.jobDeps, push, presence, pushServer: "https://chat.example.com" });
  const drain = (now?: Date) => drainOutbox(f.db, handlers, now ? { now } : {});
  return { bia, push, drain };
}
const post = (userId: string, body: string, channelId = f.general.id, threadId?: string) =>
  postPersonMessage(deps(), userId, f.org.id, channelId, { body, threadId });
const remind = (messageId: string) => keepMessage(deps(), f.owner.id, f.org.id, messageId, { remindAt: at(HOUR) });
const due = () => tellMessageReminders(deps(at(HOUR + 1000)));
/** What one push hands the app when it is tapped. */
const placed = (push: ReturnType<typeof createFakePushSender>) => push.sent[0]?.data;

test("its time comes: both phones are woken with its words and the message's own place, whatever is turned off", async () => {
  const { bia, push, drain } = await phones();
  const m = await post(bia.id, "The budget is due on Friday");
  await drain();
  push.sent.length = 0;
  await setNoticePref(f.db, f.org.id, f.owner.id, "mentionsAndRequestsOnly", true);
  await setNoticePref(f.db, f.org.id, f.owner.id, "mentions", false);
  await remind(m.id);
  await drain();
  expect(push.sent).toEqual([]);
  expect(await due()).toBe(1);
  await drain();
  const [android, iphone] = [ANDROID, IPHONE].map((to) => push.sent.find((p) => p.to === to));
  if (!android || !iphone) throw new Error("a phone was not pushed");
  expect(push.sent).toHaveLength(2);

  const [n] = await f.db
    .select()
    .from(schema.notifications)
    .where(and(eq(schema.notifications.userId, f.owner.id), eq(schema.notifications.kind, "message_reminder")));
  const data = {
    orgId: f.org.id,
    kind: "message_reminder",
    notificationId: n?.id,
    server: "https://chat.example.com",
    user: f.owner.id,
    channelId: f.general.id,
    messageId: m.id,
  };
  const words = { title: `Recordatorio · #${f.general.name}`, body: "bia: The budget is due on Friday" };
  // Android: high priority (it wakes a sleeping phone), a data message for the app's own channel.
  expect(fcmMessage(android).message).toEqual({
    token: ANDROID,
    android: { priority: "HIGH", ttl: "86400s" },
    data: {
      title: words.title,
      message: words.body,
      body: JSON.stringify(data),
      channelId: "default",
      sound: "default",
      tag: n?.id as string,
    },
  });
  // The iPhone: an alert with sound, at once, stacked with its conversation.
  const apns = apnsRequest(iphone, "com.example.app");
  expect(apns.headers).toMatchObject({ "apns-push-type": "alert", "apns-priority": "10", "apns-collapse-id": n?.id });
  expect(apns.body.aps).toMatchObject({ alert: words, sound: "default", "thread-id": `c:${f.general.id}` });
  expect(apns.body.body).toEqual(data);

  // Told once, however often it is asked.
  expect(await due()).toBe(0);
  await drain();
  expect(push.sent).toHaveLength(2);
});

test("the app open elsewhere: the phones wait 45 s and are told if it is still unread", async () => {
  const presence = createMemoryPresence();
  const { bia, push, drain } = await phones(presence);
  const m = await post(bia.id, "Later");
  await drain();
  push.sent.length = 0;
  await presence.connect(f.org.id, f.owner.id, "tab-1");
  await remind(m.id);
  await due();
  await drain();
  expect(push.sent).toEqual([]);
  await drain(at(PUSH_ACTIVE_DELAY_MS + 1000));
  expect(push.sent).toHaveLength(2);
});

test("deleted before its time, or between its time and the push: nothing reaches a phone", async () => {
  const { bia, push, drain } = await phones();
  const [before, between] = [await post(bia.id, "Gone before"), await post(bia.id, "Gone between")];
  await drain();
  push.sent.length = 0;
  await remind(before.id);
  await remind(between.id);
  await deleteMessage(deps(), bia.id, f.org.id, before.id);
  expect(await due()).toBe(1);
  await deleteMessage(deps(), bia.id, f.org.id, between.id);
  await drain();
  expect(push.sent).toEqual([]);
});

test("due while the server was down: told when it is back", async () => {
  const { bia, push, drain } = await phones();
  const m = await post(bia.id, "Overnight");
  await drain();
  push.sent.length = 0;
  await remind(m.id);
  expect(await tellMessageReminders(deps(at(30 * HOUR)))).toBe(1);
  await drain();
  expect(push.sent).toHaveLength(2);
});

test("said in a task or about a file, it names the task or the file, which the apps open at it", async () => {
  const { push, drain } = await phones();
  const me = { type: "person" as const, userId: f.owner.id };
  const issue = await createIssue(deps(), me, f.org.id, { title: "Refund the order" });
  const task = await openTaskConversation(f.db, me, f.org.id, issue.id);
  const inTask = await post(f.owner.id, "Ask the bank", task.channelId, task.rootId);
  const file = await makeLiveFile(f);
  const about = await openFileConversation(f.artifactDeps, f.owner.id, f.org.id, file.id);
  const inFile = await post(f.owner.id, "Check this total", about.channelId, about.rootId);
  await drain();
  push.sent.length = 0;

  await remind(inTask.id);
  await due();
  await drain();
  expect(placed(push)).toMatchObject({ issueNumber: String(issue.number), messageId: inTask.id });
  push.sent.length = 0;

  await remind(inFile.id);
  await due();
  await drain();
  expect(placed(push)).toMatchObject({ artifactId: file.id, messageId: inFile.id });
});
