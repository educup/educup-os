import { expect, test } from "bun:test";
import { schema } from "@agenteschat/db";
import { deskRights, operatorRights } from "@agenteschat/ui/support-access";
import { readDetail, resources } from "../src/support-desk/detail";
import { executeOperation, reviewOperation } from "../src/support-desk/operations";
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
