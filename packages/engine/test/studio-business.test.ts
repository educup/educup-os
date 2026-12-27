import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, schema } from "@agenteschat/db";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../src";
import type { Caller } from "../src/studio/access";
import { decideOperation, invokeOperation, operationReceipts, toolsForApp } from "../src/studio/business";
import { context, updateSettings } from "../src/studio/catalog";
import { authenticate, createKey, listKeys, revokeKey } from "../src/studio/identity";
import { projectFixture } from "./studio-fixture";

const origin = "https://chat.example.com";
test("two teams, scoped business clients and human receipts isolate data and commit a reviewed effect once", async () => {
  const f = await projectFixture("leave");
  try {
    const { db, orgId, admin, editor, second, viewer, open, accept, publish, appId } = f;
    const alpha = randomUUID(),
      beta = randomUUID();
    await db.insert(schema.orgRoles).values([
      { id: alpha, orgId, name: "Product" },
      { id: beta, orgId, name: "Sales" },
    ]);
    await db
      .insert(schema.organizationMemberRoles)
      .values([editor, second, viewer].map((a, i) => ({ orgId, userId: a.userId, roleId: i === 2 ? beta : alpha })));
    await updateSettings(db, admin, {
      ...f.settings,
      expected: 2,
      grants: [
        { kind: "role", id: alpha, rights: ["run", "records", "team", "decide", "edit"] },
        { kind: "role", id: beta, rights: ["run", "records", "team", "decide"] },
      ],
    });
    const v = await accept(await open());
    await publish(v);
    const use = (actor: Caller, op: string, args: Record<string, unknown>, key?: string) =>
      invokeOperation(db, actor, appId, op, args, key);
    const key = await createKey(db, editor, origin, {
      appId,
      kind: "personal",
      name: "Leave client",
      purpose: "business",
      days: 10,
      rights: ["run", "records"],
    });
    const header = "Bearer " + key.token;
    expect(await authenticate(db, header, origin)).toBeNull();
    expect(await authenticate(db, header, origin, randomUUID())).toBeNull();
    const caller = await authenticate(db, header, origin, appId);
    if (!caller) throw Error("Key rejected");
    expect((await toolsForApp(db, caller, appId)).map((v) => v.id)).toEqual(["list_requests", "request_leave"]);
    await expect(use(caller, "team_requests", {})).rejects.toBeInstanceOf(ForbiddenError);
    await expect(use(caller, "request_leave", { title: "Test", days: 500 }, randomUUID())).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(
      use(caller, "request_leave", { title: "Test", teamId: beta, days: 1 }, randomUUID()),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const args = { title: "Time off", days: 3, teamId: alpha };
    const once = randomUUID();
    const request = () => use(caller, "request_leave", args, once);
    expect(await request()).toMatchObject({ status: "approval" });
    expect((await use(editor, "list_requests", {})).result).toMatchObject({ items: [] });
    const r = (await operationReceipts(db, editor, appId))[0];
    if (!r) throw Error("No decision");
    await expect(use(caller, "request_leave", { ...args, days: 4 }, once)).rejects.toBeInstanceOf(ConflictError);
    const decide = (actor: Caller, proof = r.approval) => decideOperation(db, actor, appId, r.receiptId, proof, true);
    await expect(decide(caller)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(decide(editor, "old")).rejects.toBeInstanceOf(ConflictError);
    await expect(decide(second)).rejects.toBeInstanceOf(NotFoundError);
    const [one, two] = await Promise.all([decide(editor), decide(editor)]);
    expect(one).toEqual(two);
    expect(await request()).toEqual(one);
    expect((await db.select().from(schema.studioRecords)).length).toBe(1);
    const id = one.result?.id;
    expect(id).toBeString();
    expect((await use(second, "list_requests", {})).result).toMatchObject({ items: [] });
    expect((await use(viewer, "team_requests", {})).result).toMatchObject({ items: [] });
    expect((await use(second, "team_requests", {})).result).toMatchObject({ items: [{ id, fields: args }] });
    const rule = { id, decision: "approved", revision: 1 };
    await expect(use(editor, "decide_leave", rule, randomUUID())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(use(viewer, "decide_leave", rule, randomUUID())).rejects.toBeInstanceOf(ForbiddenError);
    expect(await use(second, "decide_leave", rule, randomUUID())).toMatchObject({ status: "approval" });
    const pending = (await operationReceipts(db, second, appId))[0];
    if (!pending) throw Error("No team review");
    const roles = schema.organizationMemberRoles;
    await db.delete(roles).where(and(eq(roles.orgId, orgId), eq(roles.userId, second.userId), eq(roles.roleId, alpha)));
    await expect(decideOperation(db, second, appId, pending.receiptId, pending.approval, true)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect((await use(editor, "list_requests", {})).result).toMatchObject({ items: [{ status: "pending" }] });
    await db.insert(roles).values({ orgId, userId: second.userId, roleId: alpha });
    await decideOperation(db, second, appId, pending.receiptId, pending.approval, true);
    expect((await use(editor, "list_requests", {})).result).toMatchObject({
      items: [{ status: "approved", revision: 2 }],
    });
    await request();
    await use(caller, "request_leave", args, randomUUID());
    const last = (await operationReceipts(db, editor, appId)).find((x) => x.status === "approval");
    if (!last) throw Error("Missing last request");
    await revokeKey(db, editor, key.id);
    await expect(decideOperation(db, editor, appId, last.receiptId, last.approval, true)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect(await authenticate(db, header, origin, appId)).toBeNull();
    await expect(use(caller, "list_requests", {})).rejects.toBeInstanceOf(ForbiddenError);
    expect(JSON.stringify(await listKeys(db, admin, appId))).not.toContain(key.token);
    expect(JSON.stringify(await db.select().from(schema.auditLog))).not.toContain(args.title);
  } finally {
    await f.close();
  }
});

test("development credentials cannot run business operations and revocation cancels a submitted draft", async () => {
  const f = await projectFixture();
  try {
    const { db, editor, admin, appId, open, submit, review } = f;
    const dev = await createKey(db, editor, origin, {
      appId,
      kind: "personal",
      purpose: "development",
      rights: ["source", "edit"],
      days: 2,
      name: "Editor",
    });
    const token = "Bearer " + dev.token;
    expect(await authenticate(db, token, origin, appId)).toBeNull();
    const actor = await authenticate(db, token, origin);
    if (!actor) throw Error("Missing caller");
    expect((await context(db, actor, appId)).rights).not.toContain("run");
    await expect(
      createKey(db, actor, origin, {
        appId,
        kind: "service",
        purpose: "business",
        rights: ["run"],
        days: 1,
        name: "Delegate",
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const d = await open(actor);
    await submit(d);
    await revokeKey(db, admin, dev.id);
    await expect(review(d)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await authenticate(db, token, origin)).toBeNull();
  } finally {
    await f.close();
  }
});
