import { expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type CustomDeps, connectionHeaders, createVaultItem, mcpSessionOver, updateVaultItem } from "../src";
import * as config from "../src/configuration";
import { vaultSetup } from "./vault-fixtures";

test("connecting a reviewed account requires owner consent and resolves only a live, scoped Vault reference", async () => {
  const { f, deps: vault, bruno } = await vaultSetup();
  try {
    const { db, owner, org } = f;
    const who = { orgId: org.id, userId: owner.id };
    const deps = { db, blobs: f.artifactDeps.blobs };
    const sent: Record<string, string>[] = [];
    const custom: CustomDeps = {
      db,
      keyWrappers: [f.keyWrapper],
      publicUrl: "https://chat.example.com",
      resolveHost: async () => ["93.184.216.34"],
      connect: async (_conn, headers) => {
        sent.push(headers);
        const server = new McpServer({ name: "calendar", version: "1" });
        server.registerTool("list_days", { inputSchema: {}, annotations: { readOnlyHint: true } }, async () => ({
          content: [],
        }));
        const [remote, local] = InMemoryTransport.createLinkedPair();
        await server.connect(remote);
        return mcpSessionOver(local);
      },
    };
    const { id } = await config.createConfigurationSource(deps, who, { name: "Reports" });
    const auth = {
      token: (await config.issueConfigurationToken(deps, who, id, { scopes: config.configScopes })).token ?? "",
    };
    const url = "https://calendar.example.com/mcp";
    const reference = "CALENDAR_KEY";
    const { planId, manifestDigest } = await config.planConfiguration(deps, id, auth, {
      mode: "snapshot",
      baseRevision: 0,
      revision: "first",
      schemaVersion: "1.0",
      resources: [
        {
          id: "calendar",
          name: "Calendar",
          kind: "mcp-server",
          transport: "streamable-http",
          url,
          authentication: { type: "bearer", reference },
        },
      ],
    });
    await config.reviewConfiguration(deps, who, id, { planId, manifestDigest });
    await config.applyConfiguration(deps, id, auth, { baseRevision: 0, planId, manifestDigest }, "calendar-first");
    const [row] = await db.select().from(config.resources).where(eq(config.resources.sourceId, id));
    if (!row) throw new Error("No resource");
    const input = {
      baseRevision: 1,
      resourceId: row.id,
      endpoint: "default",
      url,
      confirm: true,
      vaultReference: reference,
    };
    const connect = (options: unknown, principal = who) =>
      config.connectConfiguration(deps, custom, principal, id, options);
    await expect(connect(input)).rejects.toMatchObject({ code: "vault_reference" });
    const key = await createVaultItem(vault, owner.id, org.id, {
      kind: "key",
      scope: "personal",
      title: "Calendar",
      keyName: reference,
      secret: "example-secret-one",
    });
    await expect(connect({ ...input, url: "https://other.example.com/mcp" })).rejects.toMatchObject({
      code: "not_allowed",
    });
    await expect(connect({ ...input, vaultReference: "DIFFERENT" })).rejects.toMatchObject({ code: "not_allowed" });
    await expect(connect(input, { ...who, userId: bruno.id })).rejects.toMatchObject({ code: "not_found" });
    expect(sent).toHaveLength(0);
    const connected = await connect(input);
    expect(connected.status).toBe("connected");
    expect(JSON.stringify(connected)).not.toContain("example-secret");
    const [conn] = await db
      .select()
      .from(schema.connectorConnections)
      .where(eq(schema.connectorConnections.serverUrl, url));
    if (!conn) throw new Error("Missing account");
    expect(conn.ownerUserId).toBe(owner.id);
    expect(await db.select().from(schema.agentScopes).where(eq(schema.agentScopes.connectionId, conn.id))).toHaveLength(
      0,
    );
    expect(await connectionHeaders(custom, conn)).toEqual({ authorization: "Bearer example-secret-one" });
    expect(sent).toContainEqual({ authorization: "Bearer example-secret-one" });
    await updateVaultItem(vault, owner.id, org.id, key.id, { secret: "example-secret-two" });
    expect(await connectionHeaders(custom, conn)).toEqual({ authorization: "Bearer example-secret-two" });
    await config.updateConfigurationSource(deps, who, id, { enabled: false });
    await expect(connectionHeaders(custom, conn)).rejects.toMatchObject({ code: "not_allowed" });
    await config.updateConfigurationSource(deps, who, id, { enabled: true });
    await db.update(schema.vaultItems).set({ allAgents: false }).where(eq(schema.vaultItems.id, key.id));
    await expect(connectionHeaders(custom, conn)).rejects.toMatchObject({ code: "not_allowed" });
  } finally {
    await f.close();
  }
}, 30_000);
