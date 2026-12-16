import { expect, test } from "bun:test";
import { and, type Database, eq, schema, sql } from "@agenteschat/db";
import { createTestDatabase, restoreTestDatabase } from "@agenteschat/db/testing";
import { createOrganization, type PanelAction, type PanelPolicy, panelApprovals } from "../src";

import { addMember, addUser, setup } from "./fixtures";

test("one durable human claim survives a database restart without crossing workspaces", async () => {
  let f = await createTestDatabase();
  async function restart() {
    if (!f.pglite) return;
    const snapshot = await f.pglite.dumpDataDir("none");
    await f.close();
    f = restoreTestDatabase(snapshot);
  }
  try {
    const operator = await addUser(f.db, "operator");
    const { organization: org } = await createOrganization(f.db, operator.id, { name: "Synthetic" });
    const reviewer = await addMember(f.db, org.id, "admin", "reviewer");
    const outsider = await addUser(f.db, "outsider");
    const { organization: other } = await createOrganization(f.db, outsider.id, { name: "Other" });
    const action: PanelAction = {
      binding: {
        version: 1,
        orgId: org.id,
        installationId: "installation",
        connectionId: "connection",
        resource: "conversation/42",
        audience: "staff",
        revision: "v1",
      },
      operatorId: operator.id,
      assistantId: null,
      tool: "simulate",
      destination: "fixture",
      arguments: { example: "never audit this body" },
      expiresAt: Date.now() + 600000,
    };
    let denied = "";
    let revision = "v1";
    const resolve: PanelPolicy = async (_tx, user, role, request) =>
      user === denied || (role === "review" && user !== reviewer.id) ? null : { ...request.binding, revision };
    const host = (userId: string, orgId = org.id, db: Database = f.db) =>
      panelApprovals({ db, orgId, userId, assistantId: null, resolve });
    const id = crypto.randomUUID();
    await host(operator.id).request(id, action);
    expect(await host(operator.id).request(id, action)).toBe("requested");
    await expect(host(operator.id).request(id, { ...action, destination: "changed" })).rejects.toThrow();
    await expect(host(operator.id).approve(id, action)).rejects.toThrow();
    await expect(host(outsider.id, other.id).approve(id, action)).rejects.toThrow();
    await expect(host(outsider.id).approve(id, action)).rejects.toThrow();
    await expect(host(reviewer.id).approve(id, { ...action, destination: "changed" })).rejects.toThrow();
    await host(reviewer.id).approve(id, action);
    await restart();
    await expect(host(operator.id).claim(id, { ...action, destination: "changed" })).rejects.toThrow();
    await expect(
      host(operator.id).claim(id, { ...action, binding: { ...action.binding, revision: "v2" } }),
    ).rejects.toThrow();
    revision = "v2";
    await expect(host(operator.id).claim(id, action)).rejects.toThrow();
    revision = "v1";
    for (const user of [operator.id, reviewer.id]) {
      denied = user;
      await expect(host(operator.id).claim(id, action)).rejects.toThrow();
      denied = "";
      await f.db.update(schema.users).set({ blockedAt: new Date() }).where(eq(schema.users.id, user));
      await expect(host(operator.id).claim(id, action)).rejects.toThrow();
      await f.db.update(schema.users).set({ blockedAt: null }).where(eq(schema.users.id, user));
    }
    const results = await Promise.allSettled([
      host(operator.id).claim(id, action),
      host(operator.id).claim(id, action),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await restart();
    await expect(host(operator.id).claim(id, action)).rejects.toThrow();
    const log = await f.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.orgId, org.id), eq(schema.auditLog.targetId, id)));
    expect(log.map((r) => r.action).sort()).toEqual(["panel.approved", "panel.claimed", "panel.requested"]);
    expect(log.every((r) => r.actorType === "person")).toBe(true);
    expect(JSON.stringify(log)).not.toContain("never audit");
    const [row] = await f.db.select().from(schema.panelApprovals);
    expect(row).toMatchObject({
      operatorId: operator.id,
      reviewerId: reviewer.id,
      assistantId: null,
      state: "claimed",
    });
    expect(JSON.stringify(row)).not.toContain("never audit");
    const independent = { ...action, operatorId: outsider.id, binding: { ...action.binding, orgId: other.id } };
    expect(await host(outsider.id, other.id).request(id, independent)).toBe("requested");
    await expect(host(outsider.id, other.id).claim(id, independent)).rejects.toThrow();
    const late = crypto.randomUUID();
    await host(operator.id).request(late, action);
    await host(reviewer.id).approve(late, action);
    const consumer = panelApprovals({
      db: f.db,
      orgId: org.id,
      userId: operator.id,
      assistantId: null,
      resolve: async (tx, user, role, input) => {
        const [receipt] = await tx
          .select({ state: schema.panelApprovals.state })
          .from(schema.panelApprovals)
          .where(and(eq(schema.panelApprovals.orgId, org.id), eq(schema.panelApprovals.id, late)));
        if (role === "review" && receipt?.state === "claimed") return null;
        return resolve(tx, user, role, input);
      },
    });
    await expect(consumer.claim(late, action)).rejects.toThrow();
    await expect(host(operator.id).claim(late, action)).rejects.toThrow();
    const expired = crypto.randomUUID();
    await host(operator.id).request(expired, action);
    await host(reviewer.id).approve(expired, action);
    await f.db
      .update(schema.panelApprovals)
      .set({ expiresAt: sql`clock_timestamp()` })
      .where(eq(schema.panelApprovals.id, expired));
    await expect(host(operator.id).claim(expired, action)).rejects.toThrow();
    const cancelled = crypto.randomUUID();
    await host(operator.id).request(cancelled, action);
    await f.db.update(schema.users).set({ blockedAt: new Date() }).where(eq(schema.users.id, operator.id));
    await expect(host(operator.id).cancel(cancelled)).rejects.toThrow();
    await f.db.update(schema.users).set({ blockedAt: null }).where(eq(schema.users.id, operator.id));
    await host(operator.id).cancel(cancelled);
    await expect(host(reviewer.id).approve(cancelled, action)).rejects.toThrow();
    const members = schema.organizationMembers;
    const removed = await f.db
      .delete(members)
      .where(and(eq(members.orgId, org.id), eq(members.userId, reviewer.id)))
      .returning();
    await f.db.insert(members).values(removed);
    await expect(host(operator.id).request(id, action)).rejects.toThrow();
    await expect(host(operator.id).claim(id, action)).rejects.toThrow();
  } finally {
    await f.close();
  }
}, 60000);

test("a delegated operation keeps its human requester and rechecks the assistant", async () => {
  const f = await setup();
  try {
    const { db, owner, org, agent } = f;
    const reviewer = await addMember(db, org.id, "admin", "Reviewer");
    const host = (userId: string, assistantId: string | null) =>
      panelApprovals({
        db,
        userId,
        assistantId,
        orgId: org.id,
        resolve: async (_tx, user, role, request) =>
          role === "review" && user !== reviewer.id ? null : request.binding,
      });
    const operation: PanelAction = {
      operatorId: owner.id,
      assistantId: agent.id,
      tool: "simulate",
      arguments: {},
      destination: "fixture",
      expiresAt: Date.now() + 60000,
      binding: {
        version: 1,
        orgId: org.id,
        installationId: "install",
        connectionId: "connection",
        audience: "staff",
        resource: "example",
        revision: "1",
      },
    };
    const id = crypto.randomUUID();
    const delegated = host(owner.id, agent.id);
    await delegated.request(id, operation);
    await expect(host(reviewer.id, agent.id).approve(id, operation)).rejects.toThrow();
    await host(reviewer.id, null).approve(id, operation);
    await expect(host(owner.id, null).claim(id, operation)).rejects.toThrow();
    await db.update(schema.agents).set({ archivedAt: new Date() }).where(eq(schema.agents.id, agent.id));
    await expect(delegated.claim(id, operation)).rejects.toThrow();
    await host(reviewer.id, null).cancel(id);
    await db.update(schema.agents).set({ archivedAt: null }).where(eq(schema.agents.id, agent.id));
    await expect(delegated.claim(id, operation)).rejects.toThrow();
    const second = crypto.randomUUID();
    await delegated.request(second, operation);
    await host(reviewer.id, null).approve(second, operation);
    expect(await delegated.claim(second, operation)).toMatchObject({
      reviewerId: reviewer.id,
      action: { operatorId: owner.id, assistantId: agent.id },
    });
  } finally {
    await f.close();
  }
}, 60000);
