import { expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import { readZip } from "@agenteschat/engine";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { mcp } from "./ai-apps";
import { browser, createTestServer, joinByInvitation, ORIGIN, seedOrg, signUp } from "./harness";

test("private drafts survive reconnects, reject stale edits and lose access with the role", async () => {
  const s = await createTestServer({ env: { WORKSPACE_APPS: "true" } });
  try {
    const owner = browser(s);
    await signUp(owner, "owner@example.com");
    const { orgId } = await seedOrg(owner);
    const member = await joinByInvitation(s, owner, orgId, "editor@example.com", { role: "admin" });
    const roles = schema.organizationMemberRoles;
    const [role] = await s.db
      .select()
      .from(roles)
      .innerJoin(schema.users, eq(roles.userId, schema.users.id))
      .where(and(eq(roles.orgId, orgId), eq(schema.users.email, "editor@example.com")));
    if (!role) throw Error("missing editor");
    const editorRoleId = role.organization_member_roles.roleId;
    const projectId = crypto.randomUUID();
    const path = `/api/app/organizations/${orgId}/apps/projects`;
    const run = (client: typeof owner, action: string, args: Record<string, unknown> = {}) =>
      client(path, { json: { action, projectId, ...args } });
    const created = await run(owner, "create", { name: "Leave", template: "website", editorRoleId });
    expect(created.status).toBe(200);
    expect((await run(member, "open")).status).toBe(200);
    expect((await run(member, "queue", { expected: 0, base: 0 })).status).toBe(403);
    expect((await run(owner, "queue", { expected: 0, base: 0 })).status).toBe(200);
    expect(await (await run(member, "open")).json()).toMatchObject({ publisher: false, releases: [] });
    expect((await run(member, "publish", { sequence: 1, base: 0 })).status).toBe(403);
    expect((await run(owner, "publish", { sequence: 1, base: 0 })).status).toBe(200);
    const published = await (await run(member, "download", { sequence: 1, base: 1 })).json();
    expect(published).toHaveProperty("archive");
    expect(published).not.toHaveProperty("bundle");
    const issued = await run(member, "issue");
    expect(issued.status).toBe(200);
    const { token } = (await issued.json()) as { token: string };
    const call = async (name: string, args: Record<string, unknown> = {}, bearer = token) =>
      s.app.request("/mcp/apps", {
        method: "POST",
        headers: {
          authorization: `Bearer ${bearer}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });
    expect((await mcp(s, token, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
    expect((await call("drafts_open", {}, "unrelated")).status).toBe(401);
    const sdk = async (name: string, bearer: string) => {
      const client = new Client({ name, version: "1.0.0" });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp/apps`), {
          requestInit: { headers: { authorization: `Bearer ${bearer}` } },
          fetch: async (input, init) => s.app.request(String(input), init as RequestInit),
        }),
      );
      return client;
    };
    const ownerToken = ((await (await run(owner, "issue")).json()) as { token: string }).token;
    const clients = await Promise.all([sdk("one", ownerToken), sdk("two", token)]);
    try {
      const [first, second] = clients;
      expect((await first.listTools()).tools.map((t) => t.name).sort()).toEqual([
        "drafts_open",
        "drafts_restore",
        "drafts_save",
      ]);
      expect(
        (await first.callTool({ name: "drafts_save", arguments: { expected: 0, content: "Owner only" } }))
          .structuredContent,
      ).toMatchObject({ revision: 1 });
      expect((await second.callTool({ name: "drafts_open", arguments: {} })).structuredContent).toMatchObject({
        revision: 0,
        content: "Leave",
      });
    } finally {
      await Promise.all(clients.map((client) => client.close()));
    }
    await run(owner, "revoke");
    expect((await call("drafts_open", {}, ownerToken)).status).toBe(401);
    const content = "<script>example</script>";
    const saved = await call("drafts_save", { expected: 0, content });
    expect(await saved.json()).toMatchObject({ result: { structuredContent: { content, revision: 1 } } });
    expect((await run(member, "save", { expected: 0, content: "old" })).status).toBe(409);
    expect(await (await run(member, "open")).json()).toMatchObject({ revision: 1, content });
    expect(await (await run(owner, "open")).json()).toMatchObject({ revision: 1, content: "Owner only" });
    const { archive } = (await (await run(member, "export")).json()) as { archive: string };
    const entries = readZip(Buffer.from(archive, "base64"), { maxFiles: 8, maxBytes: 100000 });
    expect(entries.map((e) => e.path)).toContain("app.yaml");
    expect(new TextDecoder().decode(entries.find((e) => e.path === "index.html")?.data)).toContain("&lt;script&gt;");
    expect(await (await call("drafts_restore", { expected: 1, checkpoint: 0 })).json()).toMatchObject({
      result: { structuredContent: { content: "Leave", revision: 2 } },
    });
    const race = await Promise.all(["A", "B"].map((content) => run(member, "save", { expected: 2, content })));
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    for (let expected = 3; expected < 14; expected++)
      expect((await run(member, "save", { expected, content: String(expected) })).status).toBe(200);
    expect(await (await run(member, "open")).json()).toMatchObject({
      revision: 14,
      checkpoints: [13, 12, 11, 10, 9, 8, 7, 6, 5, 4],
    });
    expect((await run(member, "restore", { expected: 14, checkpoint: 3 })).status).toBe(404);
    expect(await (await call("drafts_save", { expected: 1, content: "stale" })).json()).toMatchObject({
      result: { isError: true },
    });
    const audit = await s.db
      .select({ action: schema.auditLog.action, details: schema.auditLog.details })
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.orgId, orgId), eq(schema.auditLog.targetId, projectId)));
    expect(audit.some((entry) => entry.details.via === "mcp")).toBe(true);
    const releases = ["workspace_project.queue", "workspace_project.publish", "workspace_project.download"];
    expect(
      audit
        .filter((entry) => releases.includes(entry.action))
        .map((entry) => entry.action)
        .sort(),
    ).toEqual(releases.sort());
    for (const { action, details } of audit) {
      expect(Object.keys(details).sort()).toEqual(
        releases.includes(action) ? ["base", "revision", "sequence", "via"] : ["revision", "via"],
      );
    }
    await s.db
      .delete(roles)
      .where(
        and(
          eq(roles.orgId, orgId),
          eq(roles.roleId, editorRoleId),
          eq(roles.userId, role.organization_member_roles.userId),
        ),
      );
    expect((await call("drafts_open")).status).toBe(401);
    expect((await run(member, "open")).status).toBe(404);
    expect((await run(member, "download", { sequence: 1, base: 1 })).status).toBe(404);
  } finally {
    await s.close();
  }
}, 60000);
