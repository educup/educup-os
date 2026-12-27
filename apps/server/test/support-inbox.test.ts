import { expect, test } from "bun:test";
import { schema } from "@agenteschat/db";
import { storeCustomConnection } from "@agenteschat/engine";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp } from "./harness";

test("only account operators can see and acknowledge support versions", async () => {
  const server = await createTestServer();
  try {
    const me = browser(server);
    const { user } = (await (await signUp(me, "operator@example.com")).json()) as { user: { id: string } };
    const { orgId } = await seedOrg(me);
    const member = await joinByInvitation(server, me, orgId, "other@example.com");
    const connectionId = crypto.randomUUID();
    const account = { orgId, connectionId };
    const path = `/api/app/organizations/${orgId}/support/${connectionId}/conversations`;
    await server.db.insert(schema.supportAccounts).values({ ...account, provider: "intercom", enabled: true });
    await server.db.insert(schema.supportOperators).values({ ...account, userId: user.id, queueIds: ["unassigned"] });
    await server.db.insert(schema.supportConversations).values({
      ...account,
      queueId: "unassigned",
      externalId: "42",
      state: "closed",
      title: "Fixture",
      updatedAt: new Date(),
    });
    expect(await (await member(path)).json()).toEqual({ conversations: [] });
    const json = { externalId: "42", version: 1 };
    expect(await (await member(`${path}/read`, { method: "POST", json })).json()).toEqual({ read: false });
    expect(await (await me(path)).json()).toMatchObject({ conversations: [{ unread: true }] });
    expect(await (await me(`${path}/read`, { method: "POST", json })).json()).toEqual({ read: true });
    expect(await (await me(path)).json()).toMatchObject({ conversations: [{ unread: false, state: "closed" }] });
  } finally {
    await server.close();
  }
}, 60000);

test("detail binds a shared REST grant and checks current operator, queue and provider before delivery", async () => {
  let calls = 0;
  let revoke = async () => {};
  let team = 1;
  const server = await createTestServer({
    http: (async (url: string, init: RequestInit) => {
      calls++;
      expect(url).toBe("https://api.eu.intercom.io/conversations/42?display_as=plaintext&page=1&per_page=100");
      expect(init.redirect).toBe("error");
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer synthetic-fixture");
      await revoke();
      return Response.json({
        id: "42",
        state: "open",
        team_assignee_id: team,
        updated_at: 1,
        conversation_parts: {
          conversation_parts: [{ id: "11", part_type: "note", created_at: 1, body: "Fixture" }],
          pages: { next: null },
        },
      });
    }) as unknown as typeof fetch,
  });
  try {
    const me = browser(server);
    const { user } = (await (await signUp(me, "reader@example.com")).json()) as { user: { id: string } };
    const { orgId } = await seedOrg(me);
    const other = await joinByInvitation(server, me, orgId, "other-reader@example.com");
    const { connection: conn } = await storeCustomConnection(
      {
        db: server.db,
        keyWrappers: [server.adapters.keyWrapper],
        publicUrl: "https://example.test",
        resolveHost: async () => ["93.184.216.34"],
      },
      {
        actorId: user.id,
        orgId,
        serverUrl: "https://mcp.eu.intercom.com/mcp",
        label: "Intercom",
        authType: "api_key",
        secret: { apiKey: "synthetic-fixture" },
      },
    );
    const account = { orgId, connectionId: conn.id };
    const path = `/api/app/organizations/${orgId}/support/${conn.id}/conversations/42?version=1`;
    await server.db.insert(schema.supportAccounts).values({ ...account, provider: "intercom", enabled: true });
    await server.db.insert(schema.supportOperators).values({ ...account, userId: user.id, queueIds: ["team:1"] });
    await server.db
      .insert(schema.supportConversations)
      .values({ ...account, queueId: "team:1", externalId: "42", state: "open", title: "", updatedAt: new Date(1000) });
    expect((await me(path)).status).toBe(404);
    await server.db.update(schema.supportAccounts).set({ restGrantAt: conn.updatedAt });
    expect((await other(path)).status).toBe(404);
    expect(calls).toBe(0);
    const ok = await me(path);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ parts: [{ body: "Fixture", type: "note" }] });
    team = 2;
    expect((await me(path)).status).toBe(404);
    team = 1;
    revoke = async () => {
      await server.db.delete(schema.supportOperators);
    };
    expect((await me(path)).status).toBe(404);
    expect(calls).toBe(3);
    await server.db.insert(schema.supportOperators).values({ ...account, userId: user.id, queueIds: ["team:1"] });
    await server.db.update(schema.connectorConnections).set({ revokedAt: new Date() });
    expect((await me(path)).status).toBe(404);
    expect(await (await me(path.split("/42?")[0] ?? "")).json()).toEqual({ conversations: [] });
    expect(calls).toBe(3);
  } finally {
    await server.close();
  }
}, 60000);
