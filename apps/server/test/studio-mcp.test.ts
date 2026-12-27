import { expect, test } from "bun:test";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { eq, schema } from "@agenteschat/db";
import { studio } from "@agenteschat/engine";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { connectApp } from "./ai-apps";
import { browser, createTestServer, joinByInvitation, ORIGIN, seedOrg, signUp } from "./harness";

test("public MCP journey from a clean client to reviewed publication and approved leave request", async () => {
  const t = await createTestServer({ env: { WORKSPACE_APPS: "true" } });
  const clients: Client[] = [];
  try {
    const person = browser(t);
    await signUp(person, "owner@example.com");
    const { orgId } = await seedOrg(person);
    await joinByInvitation(t, person, orgId, "reviewer@example.com", { role: "admin" });
    const users = await t.db.select().from(schema.users);
    const as = (email: string) => {
      const user = users.find((u) => u.email === email);
      if (!user) throw Error("Unknown test user");
      return { orgId, userId: user.id };
    };
    const owner = as("owner@example.com");
    const reviewer = as("reviewer@example.com");
    const { db } = t;
    const appId = randomUUID();
    const main = studio.resourceFor(ORIGIN);
    const business = studio.resourceFor(ORIGIN, appId);
    for (const target of [main, business]) {
      const challenge = await t.app.request(target, { method: "POST", body: "{}" });
      expect(challenge.status).toBe(401);
      const url = challenge.headers.get("www-authenticate")?.match(/resource_metadata="([^"]+)"/)?.[1];
      if (!url) throw Error("Missing metadata");
      expect(await (await t.app.request(url)).json()).toMatchObject({
        resource: target,
        scopes_supported: ["read", "write"],
      });
    }
    async function sdk(resource: string, bearer: string) {
      const client = new Client({ name: "public-sample", version: "1.0.0" });
      clients.push(client);
      await client.connect(
        new StreamableHTTPClientTransport(new URL(resource), {
          requestInit: { headers: { authorization: "Bearer " + bearer } },
          fetch: async (url, init) => t.app.request(String(url), init as RequestInit),
        }),
      );
      const call = async (name: string, args: Record<string, unknown>, refused = false) => {
        const result = await client.callTool({ name, arguments: args });
        if (Boolean(result.isError) !== refused)
          throw Error(name + " unexpected result " + JSON.stringify(result.content).slice(0, 320));
        return result.structuredContent as Record<string, unknown>;
      };
      return { call, names: async () => (await client.listTools()).tools.map((t) => t.name) };
    }
    const dev = await connectApp(t, person, orgId, { resource: main });
    const d = await sdk(main, dev.access);
    const authorized = await d.names();
    for (const name of [
      "apps_context",
      "apps_import",
      "checks_run",
      "preview_get",
      "commands_run",
      "capabilities_list",
      "database_schema",
      "domains_status",
      "preview_start",
      "repository_branches",
    ])
      expect(authorized).toContain(name);
    expect(await d.names()).not.toContain("request_leave");
    const held = await sdk(main, (await connectApp(t, person, orgId, { resource: main, access: "read" })).access);
    expect(await held.names()).not.toContain("drafts_open");
    await held.call("apps_create", {}, true);
    const project = {
      appId,
      name: "Leave",
      description: "Plan time off",
      category: "Team",
      backend: "static",
      audience: "workspace",
      template: "leave",
    };
    expect(await d.call("apps_create", project)).toMatchObject({ appId });
    expect(await db.select().from(schema.studioApps)).toHaveLength(0);
    await d.call("apps_create", { ...project, confirm: true });
    await d.call("apps_create", { ...project, confirm: true });
    expect(await db.select().from(schema.studioApps)).toHaveLength(1);
    const ref = { appId, draftId: randomUUID() };
    const draft = await d.call("drafts_open", { ...ref, title: "Start" });
    expect(draft.head).toBeString();
    expect(await d.call("preview_get", { ...ref, expected: draft.head })).toMatchObject({
      environment: "preview",
      kind: "static",
      ready: true,
    });
    const schemaInfo = await d.call("database_schema", { appId, revision: draft.head });
    expect(schemaInfo).toMatchObject({ migrations: {}, configured: false });
    const limits = await d.call("capabilities_list", { appId, profile: "database" });
    expect(limits).toMatchObject({ profiles: { database: ["database_schema", "database_request"] } });
    const command = await d.call("commands_run", {
      ...ref,
      expected: draft.head,
      key: randomUUID(),
      argv: ["bun", "test"],
      seconds: 15,
    });
    expect(command.state).toBe("queued");
    expect(await studio.workOnce(db, studio.noProviders, { orgId, appId })).toMatchObject({ code: "sandbox_setup" });
    expect(await d.call("logs_read", { appId, jobId: command.jobId })).toMatchObject({
      items: [{ state: "blocked", code: "sandbox_setup" }],
    });
    const read = await d.call("files_read", { appId, path: "README.md", revision: draft.head });
    expect(read.content).toBeString();
    const edit = {
      ...ref,
      requestKey: randomUUID(),
      expected: draft.head,
      message: "Add handoff",
      changes: [{ path: "handoff.md", content: "Review" }],
    };
    const next = await d.call("files_edit", edit);
    expect(next.head).not.toBe(draft.head);
    expect(await d.call("files_edit", edit)).toEqual(next);
    await d.call("files_edit", { ...edit, message: "New payload" }, true);
    const update = { ...ref, expected: String(next.head) };
    await d.call("drafts_manage", { ...update, requestKey: randomUUID(), state: "submit" });
    const review = await d.call("changes_review", update);
    const decision = { ...update, main: String(review.currentMain), digest: String(review.digest) };
    await d.call("drafts_accept", decision, true);
    await d.call("drafts_approve", decision, true);
    await studio.approveDraft(db, reviewer, decision);
    const accepted = await d.call("drafts_accept", decision);
    const request = await d.call("releases_publish", {
      appId,
      expected: null,
      key: randomUUID(),
      version: accepted.version,
    });
    expect(request.state).toBe("approval");
    const pending = (await studio.releaseQueue(db, owner, appId)).jobs.find((j) => j.jobId === request.jobId);
    if (!pending?.approval) throw Error("Missing approval");
    await studio.decidePublication(db, owner, appId, pending.jobId, pending.approval, true);
    const app = await connectApp(t, person, orgId, { resource: business, clientId: dev.clientId });
    const operations = await sdk(business, app.access);
    expect(await operations.names()).toContain("request_leave");
    expect(await operations.names()).not.toContain("files_read");
    await operations.call("files_read", { appId, path: "README.md", revision: draft.head }, true);
    expect(await operations.call("list_requests", {})).toMatchObject({ result: { items: [] } });
    const args = { title: "Leave", days: 1, requestKey: randomUUID() };
    const approval = await operations.call("request_leave", args);
    expect(approval.status).toBe("approval");
    const [receipt] = await studio.operationReceipts(db, owner, appId);
    if (!receipt) throw Error("No receipt");
    await studio.decideOperation(db, owner, appId, receipt.receiptId, receipt.approval, true);
    expect(await operations.call("request_leave", args)).toMatchObject({
      receiptId: receipt.receiptId,
      status: "done",
    });
    const service = await studio.createKey(db, owner, ORIGIN, {
      appId,
      kind: "service",
      name: "Reader",
      purpose: "business",
      days: 1,
      rights: ["run"],
    });
    const team = await sdk(business, service.token);
    expect(await team.names()).toEqual(["list_requests"]);
    await team.call("request_leave", args, true);
    expect(await team.call("list_requests", {})).toMatchObject({
      result: { items: [{ fields: { title: "Leave", days: 1 } }] },
    });
    // The public, dependency-free clients hit the real routes through a loopback port.
    // All grants, data and webhook signatures are made for this database and die with it.
    const writer = await studio.createKey(db, owner, ORIGIN, {
      appId,
      kind: "personal",
      name: "Example writer",
      purpose: "business",
      days: 1,
      rights: ["run", "records"],
    });
    const expired = await studio.createKey(db, owner, ORIGIN, {
      appId,
      kind: "personal",
      name: "Expired",
      purpose: "business",
      days: 1,
      rights: ["run"],
    });
    await db
      .update(schema.studioCredentials)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.studioCredentials.id, expired.id));
    const id = randomUUID(),
      ts = String(Math.floor(Date.now() / 1000));
    const signing = randomBytes(32);
    const body = JSON.stringify({
      version: 1,
      type: "operation.committed",
      orgId,
      appId,
      id,
      data: { label: "Día libre" },
    });
    const signature = createHmac("sha256", signing)
      .update(id + "." + ts + "." + body)
      .digest("base64");
    const listener = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        if (request.method !== "POST" || new URL(request.url).pathname !== new URL(business).pathname)
          return new Response(null, { status: 404 });
        const headers = new Headers(request.headers);
        headers.delete("host");
        return t.app.request(business, { method: "POST", headers, body: await request.text() });
      },
    });
    try {
      const py = Bun.which("python3");
      const examples = [[process.execPath, "client.ts"], ...(py ? [[py, "-B", "client.py"]] : [])];
      for (const cmd of examples) {
        const child = Bun.spawn(cmd, {
          cwd: join(import.meta.dir, "../../../docs/workspace-apps/examples"),
          env: {
            PATH: process.env.PATH ?? "",
            APPS_EXAMPLE_ENDPOINT: "http://127.0.0.1:" + listener.port + new URL(business).pathname,
            APPS_EXAMPLE_WRITER: writer.token,
            APPS_EXAMPLE_READER: service.token,
            APPS_EXAMPLE_EXPIRED: expired.token,
            APPS_EXAMPLE_SIGNED: JSON.stringify({
              body,
              secret: "whsec_" + signing.toString("base64"),
              headers: { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": "v1," + signature },
            }),
          },
          stdout: "pipe",
          stderr: "pipe",
          timeout: 15000,
        });
        const [exit, out, err] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        if (exit !== 0)
          throw Error(
            "Example " +
              cmd.at(-1) +
              " failed: " +
              err
                .replaceAll(writer.token, "[key]")
                .replaceAll(service.token, "[key]")
                .replaceAll(expired.token, "[key]")
                .slice(-700),
          );
        expect(out).toContain("denied / expired / signature OK");
      }
      const rows = await studio.operationReceipts(db, owner, appId);
      expect(rows.filter((row) => row.status === "approval")).toHaveLength(examples.length);
      expect(await team.call("list_requests", {})).toMatchObject({
        result: { items: [{ fields: { title: "Leave", days: 1 } }] },
      });
    } finally {
      await listener.stop(true);
    }
    await studio.revokeKey(db, owner, service.id);
    await expect(team.names()).rejects.toThrow();
    expect(await d.names()).toContain("apps_list");
  } finally {
    await Promise.allSettled(clients.map((c) => c.close()));
    await t.close();
  }
}, 60000);
