import { expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import { localWork, preferenceList, savePreference, updateWork } from "../src/support-desk/collaboration";
import { activeSubject, contactDetails, readActivity, readDetail, resources } from "../src/support-desk/detail";
import { applyPolicy, connectPersonal, listAccounts, removeAccount } from "../src/support-desk/installation";
import {
  executeOperation,
  operationHistory,
  reconcileOperation,
  reviewOperation,
} from "../src/support-desk/operations";
import { currentCase, markRead, searchQueue, workload } from "../src/support-desk/queue";
import { health, recover, runSupportSync } from "../src/support-desk/sync";
import { supportFixture } from "./support-desk.fixture";

test("a visible event explains only its recorded delta and a linked case has its own live authorization", async () => {
  const { deps, actor, outsider, remote, activate, sync, close } = await supportFixture();
  try {
    const at = Math.floor(Date.now() / 1000) - 600;
    const field = {
      created_at: at,
      part_type: "conversation_attribute_updated_by_admin",
      event_details: {
        attribute: { name: "Topic" },
        value: { name: "Delivery", previous: null },
        confidential: "omit",
      },
    };
    const status = { id: "41", created_at: at, part_type: "ticket_state_updated_by_admin" };
    remote.parts.push(
      { ...field, id: "31" },
      { ...field, id: "32", redacted: true },
      { ...field, id: "33", body: "A customer message" },
      {
        id: "34",
        created_at: at,
        part_type: "conversation_tags_updated",
        event_details: { tags_added: ["Blue", "Green", "Blue"], tags_removed: ["Red"] },
      },
      { id: "35", created_at: at, part_type: "default_assignment", assigned_to: { type: "admin", id: "6" } },
      { id: "36", created_at: at, part_type: "assignment", assigned_to: { type: "team", id: "2" } },
      {
        id: "37",
        created_at: at,
        part_type: "priority_changed",
        event_details: { previous_priority: "not_priority", current_priority: "priority" },
      },
      { ...status, state: "closed" },
    );
    const ticket = remote.tickets[0];
    if (!ticket) throw Error("Missing ticket");
    Object.assign(ticket.ticket_parts, {
      ticket_parts: [
        { ...status, previous_ticket_state: "submitted", ticket_state: "resolved" },
        { ...status, id: "42", ticket_state: "hidden", redacted: true },
        {
          id: "43",
          created_at: at,
          part_type: "ticket_attribute_updated_by_admin",
          updated_attribute_data: { attribute: { label: "Attempts" }, value: { label: 0, previous: false } },
        },
      ],
    });
    await activate();
    await sync();
    await sync();
    const conversation = { ...actor, externalId: "101", version: 1 };
    const target = { ...actor, externalId: "ticket:101", version: 1 };
    const { parts } = await readDetail(deps, conversation, 1);
    const change = (id: string) => parts.find((p) => p.id === id)?.change;
    expect(change("31")).toEqual({ kind: "field", field: "Topic", before: null, after: "Delivery" });
    expect(change("32")).toBeUndefined();
    expect(change("33")).toBeUndefined();
    expect(change("34")).toEqual({ kind: "tags", added: ["Blue", "Green"], removed: ["Red"] });
    expect(change("35")).toMatchObject({ kind: "assignee", name: "Operator" });
    expect(change("36")).toMatchObject({ kind: "assignee", target: "team", name: undefined });
    expect(change("37")).toEqual({ kind: "priority", before: "not_priority", after: "priority" });
    expect(change("41")).toBeUndefined();
    expect(JSON.stringify(parts)).not.toContain("omit");
    expect((await activeSubject(deps, conversation)).pageInfo.parts.some((p) => p.change)).toBe(false);
    const peer = await readDetail(deps, target, 1);
    expect(peer.parts.find((p) => p.id === "43")?.change).toEqual({
      kind: "field",
      field: "Attempts",
      before: false,
      after: 0,
    });
    expect(await readActivity(deps, target)).toEqual([
      {
        id: "41",
        type: status.part_type,
        at,
        change: { kind: "ticketStatus", before: "submitted", after: "resolved" },
      },
    ]);
    expect((await readActivity(deps, conversation)).map((e) => e.id)).toEqual(["34"]);
    await expect(readActivity(deps, { ...target, userId: outsider.userId })).rejects.toThrow();
    await expect(readActivity(deps, { ...target, version: 1000 })).rejects.toThrow();
    ticket.team_assignee_id = 2;
    await expect(readActivity(deps, target)).rejects.toThrow();
  } finally {
    await close();
  }
});

test("related records require a visible Intercom link or authorized contact history, never just a common tag", async () => {
  const { deps, actor, remote, activate, sync, close } = await supportFixture();
  try {
    const other = remote.conversations.find((row) => row.id === "104");
    if (!other) throw Error("Missing second customer");
    other.contacts = { contacts: [{ id: "77" }] };
    await activate();
    await sync();
    await sync();
    const { details } = await readDetail(deps, { ...actor, externalId: "101", version: 1 }, 1);
    expect(details?.related.filter((v) => v.kind === "conversation")).toEqual([
      expect.objectContaining({ externalId: "103", contact: true, linked: false }),
    ]);
    expect(details?.related.some((v) => v.kind === "ticket" && v.linked)).toBe(true);
  } finally {
    await close();
  }
});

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
    expect((await listAccounts(deps, me)).items[0]).toMatchObject({ complete: true, sharedAdminId: "5" });
    expect((await listAccounts(deps, second)).items[0]).not.toHaveProperty("sharedAdminId");
    const first = await searchQueue(deps, actor, { state: "all", limit: 2 });
    expect(first.counts).toMatchObject({ all: 3, tickets: 3 });
    const bySender = await searchQueue(deps, actor, { state: "all", admin: "5" });
    expect(bySender.items.length).toBeGreaterThan(0);
    expect(first.counts?.sharedInbox).toBe(bySender.items.length);
    expect((await searchQueue(deps, second, { state: "all" })).counts).not.toHaveProperty("sharedInbox");
    expect((await searchQueue(deps, actor, { state: "all", query: "no match anywhere" })).counts).toEqual(first.counts);
    expect((await searchQueue(deps, actor, { state: "all", cursor: first.next })).counts).toBeUndefined();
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
    await updateWork(deps, t, { ...chat, id: crypto.randomUUID() });
    await updateWork(deps, t, { kind: "favorite", active: true });
    const mentions = await searchQueue(deps, second, { view: "mentions" });
    expect(mentions.items).toHaveLength(1);
    expect(mentions.counts).toMatchObject({ mentions: 1, favorites: 0, created: 0 });
    const favorites = await searchQueue(deps, actor, { view: "favorites" });
    expect(favorites.items).toHaveLength(1);
    expect(favorites.counts).toMatchObject({ mentions: 0, favorites: 1, created: 0 });
    await savePreference(deps, actor, {
      kind: "view",
      key: crypto.randomUUID(),
      shared: true,
      data: { name: "Team", filters: { view: "priority" }, favorite: true },
    });
    const layout = {
      nav: true,
      details: true,
      columns: [248, 330, 320],
      hidden: [],
      sections: ["links", "details"],
      sectionsEdited: true,
      table: true,
      shortcuts: { nextConversation: "G", snooze: "" },
      sidebar: { order: ["mentions", "all"], hidden: ["viewGroup"], folders: [{ name: "Personal", views: [] }] },
    };
    await savePreference(deps, actor, { kind: "preferences", data: layout });
    expect((await preferenceList(deps, actor)).find((r) => r.kind === "preferences")).toMatchObject({
      data: layout,
      shared: false,
    });
    for (const shortcuts of [{ note: "Enter" }, { note: "Q", reply: "Q" }, { send: "S" }]) {
      await expect(
        savePreference(deps, actor, { kind: "preferences", data: { ...layout, shortcuts } }),
      ).rejects.toThrow();
    }
    await expect(
      savePreference(deps, actor, {
        kind: "preferences",
        data: { ...layout, sidebar: { ...layout.sidebar, hidden: ["unknown"] } },
      }),
    ).rejects.toThrow();
    await expect(
      savePreference(deps, actor, {
        kind: "preferences",
        data: {
          ...layout,
          sidebar: { ...layout.sidebar, folders: Array(13).fill({ name: "Out of range", views: [] }) },
        },
      }),
    ).rejects.toThrow();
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

test("individual conversation access preserves ticket reads and restricts reviews and execution", async () => {
  const { deps, remote, actor, policy, activate, sync, close } = await supportFixture();
  try {
    await activate();
    await sync();
    await sync();
    const input = async (action: Record<string, unknown>, externalId = "101", bulk = false) => ({
      ...(await currentCase(deps, actor, externalId)),
      id: crypto.randomUUID(),
      action,
      bulk,
    });
    const tag = await input({ kind: "tag", id: "green" });
    const previous = await reviewOperation(deps, actor, tag);
    Object.assign(policy.settings, { conversationActionsOnly: true });
    await activate();
    expect((await listAccounts(deps, actor)).items[0]?.conversationActionsOnly).toBe(true);
    await expect(executeOperation(deps, actor, tag, previous.confirmation)).rejects.toThrow();
    await expect(reviewOperation(deps, actor, tag)).rejects.toThrow();
    await expect(reviewOperation(deps, actor, await input({ kind: "close" }, "101", true))).rejects.toThrow();
    for (const action of [
      { kind: "note", body: "Private" },
      { kind: "reply", body: "Hi" },
      { kind: "ticket", stateId: "2" },
    ]) {
      const ticket = await input(action, "ticket:102");
      await expect(reviewOperation(deps, actor, ticket)).rejects.toThrow();
    }
    for (const action of [
      { kind: "create", typeId: "20", title: "New case", description: "Test", fields: {} },
      { kind: "contact", id: "42", name: "New" },
      { kind: "outbound", channel: "email", contact: "42", subject: "Receipt", body: "Sent" },
    ])
      await expect(reviewOperation(deps, actor, await input(action))).rejects.toThrow();
    expect(remote.writes).toHaveLength(0);
    for (const action of [
      { kind: "note", body: "Check receipt" },
      { kind: "assign", type: "admin", id: "6" },
      { kind: "reply", body: "Your receipt is ready" },
      { kind: "snooze", until: Math.floor(Date.now() / 1000) + 3600 },
      { kind: "open" },
      { kind: "close" },
    ]) {
      const before = remote.writes.length;
      const request = await input(action);
      const review = await reviewOperation(deps, actor, request);
      expect(review.shared).toBe(true);
      expect(remote.writes).toHaveLength(before);
      await expect(executeOperation(deps, actor, request, "invalid")).rejects.toThrow();
      expect(remote.writes).toHaveLength(before);
      expect((await executeOperation(deps, actor, request, review.confirmation)).state).toBe("done");
      expect(remote.writes).toHaveLength(before + 1);
    }
  } finally {
    await close();
  }
});

test("provider writes require a fresh review and are confirmed against a separate read, with contact and ticket boundaries", async () => {
  const { deps, remote, actor, activate, sync, close } = await supportFixture();
  try {
    await activate();
    await sync();
    await sync();
    const send = async (action: Record<string, unknown>, externalId = "101", bulk = false) => {
      const input = { ...(await currentCase(deps, actor, externalId)), id: crypto.randomUUID(), action, bulk };
      const review = await reviewOperation(deps, actor, input);
      const before = remote.writes.length;
      const result = await executeOperation(deps, actor, input, review.confirmation);
      expect(remote.writes.length).toBe(before + 1);
      expect(await executeOperation(deps, actor, input, review.confirmation)).toEqual(result);
      expect(remote.writes.length).toBe(before + 1);
      return result.state;
    };
    for (const action of [
      { kind: "assign", type: "admin", id: "6" },
      { kind: "assign", type: "admin", id: "0" },
      { kind: "assign", type: "team", id: "1" },
      { kind: "snooze", until: Math.floor(Date.now() / 1000) + 3600 },
      { kind: "open" },
      { kind: "close" },
      { kind: "open" },
      { kind: "tag", id: "green" },
      { kind: "tag", id: "green", remove: true },
    ])
      expect(await send(action, "101", true)).toBe("done");
    expect(await send({ kind: "attributes", title: "Updated", fields: { level: 3 } })).toBe("done");
    expect(await send({ kind: "contact", id: "42", name: "Updated contact", email: "next@example.com" })).toBe("done");
    await expect(send({ kind: "contact", id: "42", phone: "1234" })).rejects.toThrow();
    await expect(send({ kind: "contact", id: "another", name: "Other" })).rejects.toThrow();
    expect(await send({ kind: "link", id: "101" })).toBe("done");
    expect(await send({ kind: "link", id: "101", remove: true })).toBe("done");
    await expect(send({ kind: "link", id: "102" })).rejects.toThrow();
    await expect(send({ kind: "reply", body: "no internal send" }, "ticket:103")).rejects.toThrow();
    expect(await send({ kind: "ticket", stateId: "2", assignee: "6", fields: { level: "gold" } }, "ticket:102")).toBe(
      "done",
    );
    for (const kind of ["create", "convert"])
      expect(await send({ kind, typeId: "20", title: "New case", description: "Test", fields: {} })).toBe("done");
    expect(await send({ kind: "outbound", channel: "email", contact: "42", subject: "Account", body: "Sent?" })).toBe(
      "uncertain",
    );
  } finally {
    await close();
  }
});

test("page-tail receipts, identical prior replies, channel-specific drafts and changed versions", async () => {
  const { deps, remote, actor, activate, sync, close } = await supportFixture();
  try {
    const initial = remote.conversations[0];
    if (!initial) throw Error("Missing sample");
    for (let n = 0; n < 100; n++)
      remote.parts.push({ id: String(n + 1), part_type: "comment", body: "Previous", created_at: initial.updated_at });
    initial.statistics.count_conversation_parts = 100;
    await activate();
    await sync();
    await sync();
    const make = async () => ({
      ...(await currentCase(deps, actor, "101")),
      id: crypto.randomUUID(),
      action: { kind: "reply", body: "All sorted" },
    });
    const input = await make();
    await updateWork(
      deps,
      { ...actor, ...input },
      { kind: "draft", mode: "reply", text: "All sorted", previous: null },
    );
    await updateWork(
      deps,
      { ...actor, ...input },
      { kind: "draft", mode: "note", text: "Internal only", previous: null },
    );
    const review = await reviewOperation(deps, actor, input);
    expect((await executeOperation(deps, actor, input, review.confirmation)).state).toBe("done");
    const next = await make();
    const drafts = (await localWork(deps, { ...actor, ...next })).own.filter((v) => v.kind === "draft");
    expect(drafts.map((v) => v.key)).toEqual(["note"]);
    const retry = await reviewOperation(deps, actor, next);
    remote.options.repeatLast = true;
    expect((await executeOperation(deps, actor, next, retry.confirmation)).state).toBe("uncertain");
    const stale = await make();
    const plan = await reviewOperation(deps, actor, stale);
    initial.updated_at++;
    await expect(executeOperation(deps, actor, stale, plan.confirmation)).rejects.toThrow();
    expect(remote.writes).toHaveLength(2);
  } finally {
    await close();
  }
});
