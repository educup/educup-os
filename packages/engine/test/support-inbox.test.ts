import { expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { applySupportEvent, readSupportCase, supportQueue, syncSupportPage } from "../src/support-inbox";
import { addMember, setup } from "./fixtures";

test("checkpoint retry, concurrent events, account isolation and independent read receipts", async () => {
  const f = await setup();
  try {
    const { db, org } = f;
    const first = await addMember(db, org.id, "member", "first");
    const second = await addMember(db, org.id, "member", "second");
    const account = { orgId: org.id, connectionId: crypto.randomUUID() };
    const other = { ...account, connectionId: crypto.randomUUID() };
    await db
      .insert(schema.supportAccounts)
      .values([account, other].map((s) => ({ ...s, provider: "intercom", enabled: true })));
    const one = { ...account, userId: first.id };
    const two = { ...account, userId: second.id };
    await db.insert(schema.supportOperators).values([one, two]);
    const item = { externalId: "42", title: "Fixture", state: "open", updatedAt: new Date(1000) };
    await expect(
      syncSupportPage(db, account, async () => ({ items: [item, { ...item, externalId: "" }], next: "second" })),
    ).rejects.toThrow();
    expect(await supportQueue(db, one)).toHaveLength(0);
    await syncSupportPage(db, account, async (cursor) => {
      expect(cursor).toBeNull();
      return { items: [item], next: "second" };
    });
    expect(await readSupportCase(db, one, "42", 1)).toBe(true);
    expect((await supportQueue(db, one))[0]).toMatchObject({ state: "open", unread: false });
    expect((await supportQueue(db, two))[0]?.unread).toBe(true);
    const update = { ...item, state: "closed", updatedAt: new Date(2000) };
    expect(await applySupportEvent(db, account, "event", update)).toBe(true);
    expect(await applySupportEvent(db, account, "event", update)).toBe(false);
    expect(await applySupportEvent(db, other, "event", item)).toBe(true);
    expect(await supportQueue(db, { ...other, userId: first.id })).toHaveLength(0);
    expect(await applySupportEvent(db, account, "older", item)).toBe(false);
    await syncSupportPage(db, account, async (cursor) => {
      expect(cursor).toBe("second");
      return { items: [item], next: null };
    });
    expect(await readSupportCase(db, one, "42", 1)).toBe(false);
    expect(await supportQueue(db, one)).toMatchObject([{ state: "closed", unread: true, version: 2 }]);
    await db.delete(schema.supportOperators).where(eq(schema.supportOperators.userId, first.id));
    expect(await supportQueue(db, one)).toHaveLength(0);
    expect(await readSupportCase(db, one, "42", 2)).toBe(false);
    expect(await supportQueue(db, two)).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 60000);
