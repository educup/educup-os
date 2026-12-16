import { expect, test } from "bun:test";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp } from "./harness";

for (const enabled of [false, true])
  test(`workspace links enabled: ${enabled}`, async () => {
    const server = await createTestServer(enabled ? { env: { WORKSPACE_APPS: "true" } } : {});
    try {
      const owner = browser(server);
      await signUp(owner, "owner@example.com");
      const { orgId } = await seedOrg(owner);
      const list = `/api/app/organizations/${orgId}/apps`;
      const links = `${list}/links`;
      const json = { name: "Calendar", category: "Team", url: "https://example.com/calendar", audience: "workspace" };
      const created = await owner(links, { json });
      if (!enabled) {
        expect(created.status).toBe(404);
        expect(
          (await owner(`${list}/projects`, { json: { action: "open", projectId: crypto.randomUUID() } })).status,
        ).toBe(404);
        expect((await server.app.request("/mcp/apps", { method: "POST" })).status).toBe(404);
        expect(await (await owner(list)).json()).not.toHaveProperty("catalog");
        return;
      }
      expect(created.status).toBe(201);
      const { id } = (await created.json()) as { id: string };
      const member = await joinByInvitation(server, owner, orgId, "member@example.com");
      expect((await member(links, { json })).status).toBe(403);
      expect(await (await member(list)).json()).toMatchObject({
        catalog: { orgId, manage: false, items: [{ id, ...json }] },
      });
      expect((await owner(`${links}/${id}`, { method: "DELETE" })).status).toBe(204);
      expect(await (await member(list)).json()).toMatchObject({ catalog: { items: [] } });
    } finally {
      await server.close();
    }
  }, 30000);
