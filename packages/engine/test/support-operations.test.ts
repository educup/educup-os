import { expect, test } from "bun:test";
import { schema } from "@agenteschat/db";
import { deskRights, operatorRights } from "@agenteschat/ui/support-access";
import { ticketType } from "../src/support-desk/catalog";
import { localWork, updateWork } from "../src/support-desk/collaboration";
import { contactDetails, readDetail, resources } from "../src/support-desk/detail";
import { subject } from "../src/support-desk/normalize";
import { executeOperation, partAck, reviewOperation, sameConversion } from "../src/support-desk/operations";
import { findPeople } from "../src/support-desk/people";
import { currentCase } from "../src/support-desk/queue";
import { supportFixture } from "./support-desk.fixture";

async function setup() {
  const f = await supportFixture();
  const { actor, policy, remote, activate, sync, deps } = f;
  const [main, privateCase, friend, duplicate] = remote.conversations;
  const [lead, operator] = policy.settings.mappings;
  if (!main || !lead || !operator || !privateCase || !friend || !duplicate) throw Error("fixture");
  Object.assign(lead, { deskRole: "supervisor", rights: deskRights });
  Object.assign(operator, {
    deskRole: "operator",
    rights: operatorRights.filter((k) => k !== "copies"),
    useSharedSender: true,
    grants: operator.grants.filter((v) => v !== "bulk"),
  });
  friend.contacts = { contacts: [{ id: "43" }] };
  privateCase.contacts = { contacts: [{ id: "44" }] };
  duplicate.state = "open";
  await activate();
  await sync();
  await sync();
  const input = async (action: object, externalId = "101") => ({
    id: crypto.randomUUID(),
    ...(await currentCase(deps, actor, externalId)),
    action,
  });
  async function send(a: object, key?: string) {
    const v = await input(a, key);
    const p = await reviewOperation(deps, actor, v);
    const r = await executeOperation(deps, actor, v, p.confirmation);
    expect(r.state).toBe("done");
    expect((await executeOperation(deps, actor, v, p.confirmation)).id).toBe(r.id);
    return p;
  }
  return { ...f, main, friend, duplicate, input, send };
}

test("formatting is explicit, escaped and bound to the reviewed note or outbound email", async () => {
  const { actor, deps, remote, input, close, send } = await setup();
  try {
    const b = "Hello & <example>\nhttps://example.org/page";
    const marks = [
      { start: 0, end: 5, style: "bold" },
      { start: b.indexOf("https:"), end: b.length, style: "link" },
    ];
    const typed = { kind: "note", body: b, marks };
    const target = { ...actor, ...(await currentCase(deps, actor, "101")) };
    const save = await updateWork(deps, target, { kind: "draft", mode: "note", text: b, marks, previous: null });
    expect((await localWork(deps, target)).own.find((v) => v.key === "note")?.data).toMatchObject({ text: b, marks });
    for (const action of [
      { ...typed, kind: "reply" },
      { ...typed, marks: [{ start: 0, end: 5, style: "link" }] },
      { ...typed, marks: [...marks, marks[0]] },
      { ...typed, marks: [{ start: 0, end: 1000, style: "italic" }] },
    ])
      await expect(reviewOperation(deps, actor, await input(action))).rejects.toThrow();
    const request = await input(typed);
    const ready = await reviewOperation(deps, actor, request);
    await expect(
      executeOperation(deps, actor, { ...request, action: { ...typed, marks: [] } }, ready.confirmation),
    ).rejects.toThrow();
    expect(remote.writes).toHaveLength(0);
    await send({ ...typed, draftRevision: save.revision });
    const rendered =
      '<b>Hello</b> &amp; &lt;example&gt;<br><a href="https://example.org/page">https://example.org/page</a>';
    expect(remote.writes.at(-1)?.body).toMatchObject({ body: rendered, message_type: "note" });
    remote.options.linkMessage = true;
    await send({ kind: "outbound", channel: "email", subject: "A follow-up", contact: "42", body: b, marks });
    expect(remote.writes.at(-1)?.body).toMatchObject({ body: rendered, message_type: "email" });
  } finally {
    await close();
  }
});
test("review binds current channel, email headers and verified copy contacts before a single human send", async () => {
  const { actor, second, main, input, remote, deps, close } = await setup();
  try {
    expect((await findPeople(deps, actor, { text: "pat" })).map((v) => v.id)).toEqual(["43"]);
    expect(await findPeople(deps, actor, { text: "private" })).toEqual([]);
    const outbound = {
      kind: "outbound",
      channel: "email",
      body: "A new message",
      subject: "Question",
      contact: "42",
      cc: ["43"],
    };
    for (const cc of [["42"], ["44"], ["43", "43"]])
      await expect(reviewOperation(deps, actor, await input({ ...outbound, cc }))).rejects.toThrow();
    await expect(reviewOperation(deps, second, await input(outbound))).rejects.toThrow();
    await expect(reviewOperation(deps, actor, await input({ ...outbound, channel: "in_app" }))).rejects.toThrow();
    const v = await input(outbound);
    const ready = await reviewOperation(deps, actor, v);
    expect(ready.recipients.cc[0]?.email).toBe("friend@example.com");
    Object.assign(remote.extra[0] ?? {}, { unsubscribed_from_emails: true });
    await expect(reviewOperation(deps, actor, v)).rejects.toMatchObject({ params: { issue: "recipientOptOut" } });
    await expect(executeOperation(deps, actor, v, ready.confirmation)).rejects.toThrow();
    Object.assign(remote.extra[0] ?? {}, { unsubscribed_from_emails: false });
    Object.assign(remote.extra[0] ?? {}, { email: "different@example.com" });
    await expect(executeOperation(deps, actor, v, ready.confirmation)).rejects.toThrow();
    const reply = await input({ kind: "reply", body: "A reply" });
    const plan = await reviewOperation(deps, actor, reply);
    Object.assign(main.source, { recipients: [{ type: "cc", email: "new@example.com" }] });
    await expect(executeOperation(deps, actor, reply, plan.confirmation)).rejects.toThrow();
    const plan2 = await reviewOperation(deps, actor, reply);
    expect(plan2.headers).toEqual([{ type: "cc", email: "new@example.com" }]);
    Object.assign(main, { channel: { current: { type: "email" } } });
    await expect(executeOperation(deps, actor, reply, plan2.confirmation)).rejects.toThrow();
    expect(remote.writes).toHaveLength(0);
  } finally {
    await close();
  }
});
test("typed fields, same-category ticket changes and isolated priority writes require fresh review", async () => {
  const { actor, input, remote, deps, send, close } = await setup();
  try {
    const ticket = "ticket:102";
    const change = { kind: "changeType", typeId: "21", stateId: "2", fields: { level: "Gold" } };
    for (const p of [
      { fields: {} },
      { typeId: "20" },
      { typeId: "22" },
      { stateId: "55" },
      { fields: { level: 1 } },
      { fields: { secret: true } },
    ])
      await expect(reviewOperation(deps, actor, await input({ ...change, ...p }, ticket))).rejects.toThrow();
    const target = { ...actor, ...(await currentCase(deps, actor, ticket)) };
    const types = await resources(deps, target, "types", "");
    expect(types.state === "ready" && types.value.length).toBe(3);
    const view = await send(change, ticket);
    expect(view.customerFields).toEqual(["level"]);
    expect(view.stateLabel?.external).toBe("In progress");
    for (const fields of [{ group: "Hidden" }, { unknown: "Hi" }, { level: "five" }, { level: 1.5 }])
      await expect(reviewOperation(deps, actor, await input({ kind: "attributes", fields }))).rejects.toThrow();
    await send({ kind: "attributes", fields: { group: "Open", level: 4 } });
    await send({ kind: "priority", value: "medium" });
    expect(remote.versions.filter((x) => x === "Preview")).toHaveLength(4);
    expect(remote.versions.every((v, i) => v !== "Preview" || remote.calls[i] === "/conversations/101")).toBe(true);
    const detail = await readDetail(deps, { ...actor, ...(await currentCase(deps, actor, "101")) }, 1);
    expect(detail.details?.priority).toBe("medium");
    expect(remote.writes).toHaveLength(3);
  } finally {
    await close();
  }
});
test("participants are explicit, merge requires a matching contact and preserves internal work", async () => {
  const { f, actor, second, duplicate, remote, input, deps, send, close } = await setup();
  try {
    const v = { kind: "participant", id: "43" };
    await expect(reviewOperation(deps, actor, await input({ ...v, id: "42", remove: true }))).rejects.toThrow();
    await expect(reviewOperation(deps, actor, await input({ ...v, id: "44" }))).rejects.toThrow();
    await send(v);
    await send({ ...v, remove: true });
    const merge = { kind: "merge", id: duplicate.id, version: 1 };
    await expect(reviewOperation(deps, second, await input(merge))).rejects.toThrow();
    for (const id of ["101", "102", "103"])
      await expect(reviewOperation(deps, actor, await input({ ...merge, id }))).rejects.toThrow();
    const x = await input(merge);
    const prepared = await reviewOperation(deps, actor, x);
    expect(prepared.mergeTarget?.title).toBe("Done");
    duplicate.title = "New topic";
    await expect(executeOperation(deps, actor, x, prepared.confirmation)).rejects.toThrow();
    const { orgId, connectionId } = actor;
    await f.db
      .insert(schema.supportLinks)
      .values({ orgId, connectionId, externalId: "101", kind: "task", targetId: "followup" });
    await send(merge);
    const links = await f.db.select().from(schema.supportLinks);
    expect(links.some((r) => r.externalId === "104" && r.kind === "task" && r.targetId === "followup")).toBe(true);
    expect(remote.writes).toHaveLength(3);
  } finally {
    await close();
  }
});

test("a first ticket reply may carry an assignment but the exact sender and body are still required", () => {
  const entry = {
    type: "ticket_part",
    part_type: "assignment",
    id: "202",
    created_at: 1234,
    author: { id: "11", type: "admin" },
    body: "<p>Your receipt is attached</p>",
    redacted: false,
    attachments: [],
  };
  const a = { kind: "reply", body: "Your receipt is attached", attachments: [], options: [] } as const;
  const intent = { ...a, attachments: [], options: [] };
  expect(partAck(entry, "11", intent)?.id).toBe("202");
  expect(partAck({ ticket_parts: { ticket_parts: [entry] } }, "11", intent)?.id).toBe("202");
  expect(partAck(entry, "12", intent)).toBeUndefined();
  for (const v of [{ part_type: "note" }, { redacted: true }, { body: "" }, { type: "event" }, { attachments: [{}] }])
    expect(partAck({ ...entry, ...v }, "11", intent)).toBeUndefined();
});
test("in-place ticket conversions and list options match the provider response", () => {
  const original = {
    id: "40",
    state: "open",
    team_assignee_id: null,
    updated_at: 300,
    contacts: { contacts: [{ id: "1" }] },
  };
  const t = subject("ticket", { ...original, category: "Customer", ticket_state: { id: "6" } });
  const before = subject("conversation", original);
  const embedded = { ...original, ticket: { type: "ticket", id: 40 } };
  expect(sameConversion(before, t, embedded)).toBe(true);
  expect(sameConversion(before, t, original)).toBe(false);
  expect(sameConversion(before, { ...t, contacts: ["2"] }, embedded)).toBe(false);
  expect(sameConversion(before, t, { ...original, ticket: { type: "ticket", id: "41" } })).toBe(false);
  expect(subject("conversation", embedded).linked[0]).toMatchObject({ kind: "ticket", id: "40" });
  const fields = ticketType({
    id: "91",
    ticket_type_attributes: {
      data: [
        {
          name: "Area",
          data_type: "list",
          input_options: {
            list_options: [
              { id: "a", label: "Receipts" },
              { id: "b", label: "Private", archived: true },
            ],
          },
        },
      ],
    },
  })?.fields;
  expect(fields).toMatchObject([{ type: "list", values: ["Receipts"], supported: true }]);
});
test("the contact card projects only opted-in company names and a tag must be in the current catalog", async () => {
  const { policy, deps, actor, remote, activate, sync, close } = await supportFixture();
  try {
    await activate();
    await sync();
    await sync();
    const v = { ...actor, ...(await currentCase(deps, actor, "101")) };
    expect((await contactDetails(deps, v, "42")).companies).toBeNull();
    await expect(
      reviewOperation(deps, actor, {
        id: crypto.randomUUID(),
        externalId: v.externalId,
        version: v.version,
        action: { kind: "tag", id: "unknown" },
      }),
    ).rejects.toThrow();
    policy.settings.fields.push("companies");
    await activate();
    await sync();
    await sync();
    const result = await contactDetails(deps, { ...actor, ...(await currentCase(deps, actor, "101")) }, "42");
    expect(result.companies).toEqual({ state: "ready", value: [{ id: "org", name: "Sample school" }] });
    expect(JSON.stringify(result)).not.toContain("7654321");
    expect(remote.writes).toHaveLength(0);
  } finally {
    await close();
  }
});

test("new email validates blind copies, checks channel permission and observes the linked conversation before reporting success", async () => {
  const { actor, remote, send, input, activate, policy, deps, close } = await setup();
  try {
    remote.options.linkMessage = true;
    const a = {
      kind: "outbound",
      channel: "email",
      contact: "42",
      subject: "About class",
      body: "Here is a receipt",
      bcc: ["43"],
    };
    const p = await send(a);
    expect(p.recipients.bcc.map((v) => v.email)).toEqual(["friend@example.com"]);
    expect(remote.writes).toEqual([
      {
        path: "/messages",
        body: expect.objectContaining({
          to: { type: "user", id: "42" },
          bcc: [{ type: "lead", id: "43" }],
          message_type: "email",
          create_conversation_without_contact_reply: true,
        }),
      },
    ]);
    expect(remote.writes[0]?.body.cc).toBeUndefined();
    Object.assign(policy.settings.mappings[0] ?? {}, { rights: deskRights.filter((r) => r !== "startEmail") });
    await activate();
    await expect(reviewOperation(deps, actor, await input(a))).rejects.toThrow();
    expect((await reviewOperation(deps, actor, await input({ ...a, channel: "in_app", bcc: [] }))).channel).toBe(
      "in_app",
    );
    expect(remote.writes).toHaveLength(1);
  } finally {
    await close();
  }
});

test("contact tags stay distinct from conversation tags and require explicit access to this contact", async () => {
  const { actor, remote, input, send, policy, activate, deps, close } = await setup();
  try {
    const a = { kind: "contactTag", id: "green", contact: "42" };
    await expect(reviewOperation(deps, actor, await input({ ...a, contact: "43" }))).rejects.toThrow();
    await expect(reviewOperation(deps, actor, await input({ ...a, remove: true }))).rejects.toThrow();
    expect((await send(a)).destination).toContain("Green");
    await expect(reviewOperation(deps, actor, await input(a))).rejects.toThrow();
    const d = await readDetail(deps, { ...actor, ...(await currentCase(deps, actor, "101")) }, 1);
    expect(d.details?.people?.[0]?.tags).toEqual([{ id: "green", name: "Green" }]);
    expect(d.details?.tags.some((t) => t.id === "green")).toBe(false);
    await send({ ...a, remove: true });
    Object.assign(policy.settings.mappings[0] ?? {}, { rights: deskRights.filter((k) => k !== "tagContacts") });
    await activate();
    await expect(reviewOperation(deps, actor, await input(a))).rejects.toThrow();
    expect(remote.writes.map((w) => w.path)).toEqual(["/contacts/42/tags", "/contacts/42/tags/green"]);
  } finally {
    await close();
  }
});
