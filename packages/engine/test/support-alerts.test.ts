import "../src/index";
import { expect, test } from "bun:test";
import { createFakePushSender } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import { listNotifications } from "../src/notifications";
import { deliverPush, stalePushNotifications } from "../src/push";
import { applySupportEvent, syncSupportPage } from "../src/support-inbox";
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
    expect(jobs.map((r) => r.payload)).toEqual([{ notificationId: one.id }]);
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
