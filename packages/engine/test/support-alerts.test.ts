import "../src/index";
import { expect, test } from "bun:test";
import { createFakePushSender } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import { listNotifications } from "../src/notifications";
import { deliverPush, stalePushNotifications } from "../src/push";
import {
  applySupportEvent,
  processSupportDeadlines,
  reconcileSupportCase,
  sweepSupportDeadlines,
  syncSupportPage,
} from "../src/support-inbox";
import { addMember, setup } from "./fixtures";

test("only named operators see live alerts and delivery checks the queue again", async () => {
  const f = await setup();
  try {
    const { org, db } = f;
    const first = await addMember(db, org.id, "member", "First");
    const second = await addMember(db, org.id, "member", "Second");
    const s = { orgId: org.id, connectionId: crypto.randomUUID() };
    await db.insert(schema.supportAccounts).values({ ...s, provider: "intercom", enabled: true });
    await db
      .insert(schema.supportOperators)
      .values([first, second].map(({ id }) => ({ ...s, userId: id, queueIds: ["team:1"] })));
    await db.insert(schema.supportOperators).values({ ...s, userId: f.owner.id, queueIds: ["team:2"] });
    await db
      .update(schema.organizationMembers)
      .set({ noticePrefs: { alerts: false } })
      .where(eq(schema.organizationMembers.userId, second.id));
    await db.insert(schema.pushDevices).values(
      [first, second].map(({ id }) => ({
        userId: id,
        platform: "ios" as const,
        locale: "en",
        token: `ExponentPushToken[${id}]`,
      })),
    );
    const item = {
      externalId: "42",
      title: "private fixture",
      queueId: "team:1",
      state: "open",
      updatedAt: new Date(1000),
    };
    await syncSupportPage(db, s, async () => ({ items: [item], next: null }));
    const notices = () => db.select().from(schema.notifications);
    expect(await notices()).toHaveLength(0);
    const addressed = { userIds: [first.id, second.id, f.owner.id, first.id], reason: "assignment" as const };
    const change = { ...item, title: "new private fixture", updatedAt: new Date(2000) };
    await applySupportEvent(db, s, "1", change, addressed);
    await applySupportEvent(db, s, "1", change, addressed);
    await applySupportEvent(db, s, "2", { ...change, updatedAt: new Date(3000) }, addressed);
    const rows = await notices();
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toContain("private fixture");
    const one = rows.find((r) => r.userId === first.id);
    const two = rows.find((r) => r.userId === second.id);
    if (!one || !two) throw new Error("Missing operator alert");
    const jobs = await db.select().from(schema.outbox).where(eq(schema.outbox.kind, "push.send"));
    expect(jobs.map((r) => r.payload)).toEqual([{ notificationId: one.id, at: expect.any(String) }]);
    const push = createFakePushSender();
    expect((await deliverPush({ db, push }, one.id)).sent).toBe(1);
    expect((await deliverPush({ db, push }, two.id)).sent).toBe(0);
    const inbox = async () => (await listNotifications({ db }, first.id, org.id)).items;
    expect(await inbox()).toHaveLength(1);
    await db
      .update(schema.supportOperators)
      .set({ queueIds: ["team:2"] })
      .where(eq(schema.supportOperators.userId, first.id));
    expect(await inbox()).toHaveLength(0);
    expect((await deliverPush({ db, push }, one.id)).sent).toBe(0);
    expect(await stalePushNotifications(db, first.id, [one.id])).toEqual([one.id]);
  } finally {
    await f.close();
  }
}, 60000);

test("mapped assignments and reply deadlines survive reconciliation without replaying imports", async () => {
  const f = await setup();
  try {
    const { db, org } = f;
    const first = await addMember(db, org.id, "member", "A");
    const second = await addMember(db, org.id, "member", "B");
    const s = { orgId: org.id, connectionId: crypto.randomUUID() };
    await db.insert(schema.supportAccounts).values({ ...s, provider: "intercom", enabled: true, replySlaMinutes: 5 });
    await db.insert(schema.supportOperators).values(
      [first, second].map(({ id }, index) => ({
        ...s,
        userId: id,
        providerAdminId: String(index + 1),
        queueIds: ["team:1"],
      })),
    );
    const item = {
      externalId: "8",
      title: "Fixture",
      state: "open",
      queueId: "team:1",
      updatedAt: new Date(1000),
      assigneeId: "1",
      waitingSince: new Date(1000),
    };
    const notices = async () => (await db.select().from(schema.notifications)).map((n) => n.userId);
    await syncSupportPage(db, s, async () => ({ items: [item], next: null }));
    expect(await processSupportDeadlines(db, s, new Date(900000))).toBe(0);
    expect(await notices()).toEqual([]);
    const moved = { ...item, assigneeId: "2", updatedAt: new Date(2000) };
    await applySupportEvent(db, s, "assigned", moved);
    expect(await notices()).toEqual([second.id]);
    const conflict = { ...moved, assigneeId: "1", waitingSince: new Date(2000) };
    await applySupportEvent(db, s, "tie", conflict);
    expect(await processSupportDeadlines(db, s, new Date(900000))).toBe(0);
    await reconcileSupportCase(db, s, async () => conflict);
    expect(await notices()).toEqual([second.id, first.id]);
    expect(await processSupportDeadlines(db, s, new Date(301999))).toBe(0);
    expect(await sweepSupportDeadlines(db, undefined, new Date(302000))).toBe(1);
    expect(await processSupportDeadlines(db, s, new Date(302001))).toBe(0);
    expect((await listNotifications({ db }, first.id, org.id)).items).toHaveLength(2);
    await db
      .update(schema.supportOperators)
      .set({ providerAdminId: null })
      .where(eq(schema.supportOperators.userId, first.id));
    expect((await listNotifications({ db }, first.id, org.id)).items).toHaveLength(0);
    await applySupportEvent(db, s, "same", { ...conflict, updatedAt: new Date(4000) });
    await applySupportEvent(db, s, "title", { ...conflict, updatedAt: new Date(5000), title: "Changed" });
    expect(await processSupportDeadlines(db, s, new Date(900000))).toBe(0);
    expect(await notices()).toEqual([second.id, first.id, first.id]);
    await applySupportEvent(db, s, "new", { ...conflict, waitingSince: new Date(8000), updatedAt: new Date(8000) });
    await applySupportEvent(db, s, "closed", { ...conflict, state: "closed", updatedAt: new Date(9000) });
    expect(await processSupportDeadlines(db, s, new Date(900000))).toBe(0);
  } finally {
    await f.close();
  }
}, 60000);
