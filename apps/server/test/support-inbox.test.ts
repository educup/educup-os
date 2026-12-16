import { expect, test } from "bun:test";
import { schema } from "@agenteschat/db";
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
    await server.db
      .insert(schema.supportConversations)
      .values({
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
