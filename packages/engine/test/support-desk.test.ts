import { expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import { localWork, preferenceList, savePreference, updateWork } from "../src/support-desk/collaboration";
import { contactDetails, readDetail, resources } from "../src/support-desk/detail";
import { applyPolicy, connectPersonal, listAccounts, removeAccount } from "../src/support-desk/installation";
import {
  executeOperation,
  operationHistory,
  reconcileOperation,
  reviewOperation,
} from "../src/support-desk/operations";
import { markRead, searchQueue, workload } from "../src/support-desk/queue";
import { health, recover, runSupportSync } from "../src/support-desk/sync";
import { supportFixture } from "./support-desk.fixture";

test("a disabled installation imports only after review, checkpoints both kinds and scopes search, SLA, history and details", async () => {
  const { f, deps, remote, actor, me, second, outsider, activate, sync, close } = await supportFixture();
  try {
    expect(remote.calls).toEqual(["/me", "/teams", "/admins"]);
    expect(await runSupportSync(deps)).toBe(false);
    expect((await listAccounts(deps, outsider)).items).toHaveLength(0);
    remote.options.extraPage = true;
    const preview = await activate();
    expect(preview.estimated).toBe(4);
    await expect(applyPolicy(deps, me, preview.token)).rejects.toThrow();
    expect(await sync()).toBe(true);
    expect((await searchQueue(deps, actor, {})).items.map((i) => i.externalId)).toEqual(["101"]);
    await sync();
    await sync();
    expect((await listAccounts(deps, me)).items[0]?.complete).toBe(true);
    const first = await searchQueue(deps, actor, { state: "all", limit: 2 });
    expect(first.items.map((i) => i.externalId)).toEqual(["104", "103"]);
    expect(
      (await searchQueue(deps, actor, { state: "all", cursor: first.next })).items.map((i) => i.externalId),
    ).toEqual(["101"]);
    expect((await searchQueue(deps, actor, { view: "tickets" })).items.map((i) => i.ticket?.category).sort()).toEqual([
      "Back-office",
      "Customer",
      "Tracker",
    ]);
    const query = { view: "escalated", priority: "urgent", query: "order", tag: "blue" };
    expect((await searchQueue(deps, actor, query)).items).toHaveLength(1);
    expect((await workload(deps, actor)).rows.reduce((n, r) => n + r.count, 0)).toBe(3);
    const target = { ...actor, externalId: "101", version: 1 };
    await expect(searchQueue(deps, outsider, {})).rejects.toThrow();
    await expect(readDetail(deps, { ...target, externalId: "102" }, 1)).rejects.toThrow();
    remote.options.details = true;
    const data = await readDetail(deps, target, 1);
    expect(data.next).toBe(2);
    expect(data.parts[2]).toMatchObject({ body: "", redacted: true });
    expect(data.details?.related.some((r) => r.externalId === "102")).toBe(false);
    expect((await readDetail(deps, target, 6)).parts).toHaveLength(57);
    const ticket = await readDetail(deps, { ...target, externalId: "ticket:101" }, 1);
    expect(ticket.details?.related.filter((r) => r.linked).map((r) => r.externalId)).toEqual(["101"]);
    const card = await contactDetails(deps, target, "42");
    expect(card.notes?.state).toBe("forbidden");
    expect(JSON.stringify(card)).not.toContain("hidden");
    expect((await searchQueue(deps, actor, { query: "case@example.com" })).items.length).toBe(1);
    expect((await resources(deps, target, "macros", "")).value).toHaveLength(1);
    expect(await markRead(deps, target)).toEqual({ read: true });
    expect((await searchQueue(deps, actor, {})).items[0]?.unread).toBe(false);
    expect((await searchQueue(deps, second, {})).items[0]?.unread).toBe(true);
    expect(await f.db.select().from(schema.notifications)).toHaveLength(0);
  } finally {
    await close();
  }
}, 60000);

test("signed receipts, duplicate and delayed delivery, provider backoff, revocation and tombstones", async () => {
  const { f, deps, remote, actor, activate, sync, webhook, policy, close } = await supportFixture();
  try {
    await activate();
    await sync();
    await sync();
    await expect(webhook("101", "bad", "conversation.admin.replied", true)).rejects.toThrow();
    expect((await webhook("101", "one")).queued).toBe(true);
    expect((await webhook("101", "one")).queued).toBe(false);
    expect((await health(deps, actor)).pending).toBe(1);
    expect(JSON.stringify(await f.db.select().from(schema.supportReceipts))).not.toContain("never retained");
    const original = remote.conversations[0];
    if (!original) throw new Error("Missing synthetic conversation");
    original.title = "Updated";
    original.updated_at++;
    await sync();
    expect((await searchQueue(deps, actor, {})).items[0]).toMatchObject({ version: 2, title: "Updated" });
    original.updated_at -= 10;
    original.title = "Late";
    await webhook("101", "two");
    await sync();
    expect((await searchQueue(deps, actor, {})).items[0]?.title).toBe("Updated");
    remote.options.limit = true;
    await sync();
    const status = await health(deps, actor);
    expect(status.code).toBe("rate_limited");
    expect(status.retry?.getTime()).toBeGreaterThan(Date.now() + 80000);
    await recover(deps, actor);
    expect(await runSupportSync(deps)).toBe(false);
    remote.options.limit = false;
    remote.options.unknown = true;
    await webhook("101", "three");
    await sync();
    expect((await searchQueue(deps, actor, {})).items).toHaveLength(0);
    await removeAccount(deps, actor, policy.revision);
    expect(await f.db.select().from(schema.supportCredentials)).toHaveLength(0);
    await expect(searchQueue(deps, actor, {})).rejects.toThrow();
  } finally {
    await close();
  }
}, 60000);

test("three audiences never share drafts, history, receipts or outgoing content", async () => {
  const { deps, remote, actor, second, outsider, activate, sync, close } = await supportFixture();
  try {
    await activate();
    await sync();
    await sync();
    const t = { ...actor, externalId: "101", version: 1 },
      other = { ...t, userId: second.userId };
    for (const mode of ["reply", "note", "chat"])
      await updateWork(deps, t, { kind: "draft", mode, text: mode + " only", previous: null });
    expect((await localWork(deps, t)).own.length).toBe(3);
    expect((await localWork(deps, other)).own).toEqual([]);
    await expect(
      updateWork(deps, t, { kind: "draft", mode: "reply", text: "another", previous: null }),
    ).rejects.toThrow();
    const chat = { kind: "chat", text: "OS only", id: crypto.randomUUID(), mentions: [second.userId] };
    await updateWork(deps, t, chat);
    await updateWork(deps, t, chat);
    await expect(
      updateWork(deps, t, { ...chat, id: crypto.randomUUID(), mentions: [outsider.userId] }),
    ).rejects.toThrow();
    expect((await localWork(deps, other)).chat).toHaveLength(1);
    expect((await searchQueue(deps, second, { view: "mentions" })).items).toHaveLength(1);
    await savePreference(deps, actor, {
      kind: "view",
      key: crypto.randomUUID(),
      shared: true,
      data: { name: "Team", filters: { view: "priority" }, favorite: true },
    });
    expect(await preferenceList(deps, second)).toHaveLength(1);
    expect(remote.writes).toHaveLength(0);
    const input = {
      id: crypto.randomUUID(),
      externalId: "101",
      version: 1,
      action: {
        kind: "reply",
        body: "Thank you",
        attachments: [{ name: "info.txt", type: "text/plain", data: "aGk=" }],
      },
    };
    const p = await reviewOperation(deps, actor, input);
    expect(p.audience).toBe("customer");
    await expect(
      executeOperation(deps, actor, { ...input, action: { kind: "reply", body: "Changed" } }, p.confirmation),
    ).rejects.toThrow();
    const sent = await executeOperation(deps, actor, input, p.confirmation);
    expect(sent.state).toBe("done");
    expect(await executeOperation(deps, actor, input, p.confirmation)).toEqual(sent);
    expect(remote.writes).toHaveLength(1);
    expect(JSON.stringify(remote.writes)).not.toContain("OS only");
    await connectPersonal(deps, second, "personal-fixture");
    const note = { ...input, id: crypto.randomUUID(), version: 2, action: { kind: "note", body: "Intercom only" } };
    const n = await reviewOperation(deps, second, note);
    expect(n).toMatchObject({ audience: "intercom", senderId: "6" });
    remote.options.lost = true;
    const status = await executeOperation(deps, second, note, n.confirmation);
    expect(status.state).toBe("uncertain");
    expect((await executeOperation(deps, second, note, n.confirmation)).state).toBe("uncertain");
    expect(remote.writes).toHaveLength(2);
    expect(remote.writes[1]?.body).toMatchObject({ admin_id: "6", message_type: "note" });
    const history = await operationHistory(deps, { ...other, version: 2 });
    expect(JSON.stringify(history)).not.toContain("Intercom only");
    await expect(reconcileOperation(deps, { ...t, version: 2 }, note.id, true)).rejects.toThrow();
    expect((await reconcileOperation(deps, { ...other, version: 2 }, note.id, true)).state).toBe("done");
  } finally {
    await close();
  }
}, 60000);

test("automatic linked-contact search, field withdrawal and point checks recover lost events without reimporting removed data", async () => {
  const { deps, f, actor, policy, activate, sync, remote, close } = await supportFixture();
  try {
    await activate();
    await sync();
    await sync();
    expect(remote.calls).toContain("/contacts/42");
    const query = () => searchQueue(deps, actor, { query: "case@example.com" });
    expect((await query()).items.map((i) => i.externalId)).toEqual(["101"]);
    policy.settings.fields = ["externalId"];
    await activate();
    expect((await query()).items).toEqual([]);
    await sync();
    await sync();
    expect((await query()).items).toEqual([]);
    expect((await searchQueue(deps, actor, { query: "person-42" })).items.length).toBe(1);
    const r = schema.supportRecords;
    await f.db
      .update(r)
      .set({ inspectAt: new Date(1) })
      .where(and(eq(r.connectionId, actor.connectionId), eq(r.externalId, "101"), eq(r.kind, "conversation")));
    remote.options.unknown = true;
    await sync();
    await sync();
    expect(remote.calls).toContain("/conversations/101");
    expect((await searchQueue(deps, actor, {})).items).toEqual([]);
    await expect(readDetail(deps, { ...actor, externalId: "101", version: 1 }, 1)).rejects.toThrow();
  } finally {
    await close();
  }
});
