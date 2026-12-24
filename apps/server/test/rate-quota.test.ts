import { afterEach, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import { mcpQuotaKeys, mcpTenMinutes } from "@agenteschat/engine";
import { mcp } from "./ai-apps";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

/**
 * "Reset quota" in Settings (ADR 0281 and 0251 addenda of 2026-12-14): an admin sees how much of `/mcp`'s and the
 * public API's limits an external agent or an integration app used, and unblocks one that ran out.
 */

let t: TestServer;
afterEach(() => t?.close());

interface Meter {
  what: string;
  window: string;
  used: number;
  limit: number;
  limited: boolean;
  resetsAt: string | null;
}

async function start() {
  t = await createTestServer({ resolveHost: async () => ["93.184.215.14"] });
  const b = browser(t);
  await signUp(b, "owner@example.com");
  return { b, ...(await seedOrg(b)) };
}

let rpc = 0;
const list = (bearer: string) => mcp(t, bearer, { jsonrpc: "2.0", id: ++rpc, method: "tools/list" });

test("an external agent that spent its ten minutes is seen, reset by an admin and works again; a member can't", async () => {
  const { b, orgId } = await start();
  const org = `/api/app/organizations/${orgId}`;
  const made = (await (await b(`${org}/external-agents`, { json: { name: "Nicole", handle: "nicole" } })).json()) as {
    externalAgent: { agent: { id: string } };
    token: string;
  };
  const agentId = made.externalAgent.agent.id;
  for (let i = 0; i < 3; i++) expect((await list(made.token)).status).toBe(200);

  const quota = `${org}/external-agents/${agentId}/quota`;
  const read = (await (await b(quota)).json()) as { sources: { kind: string; meters: Meter[] }[] };
  const own = read.sources[0];
  expect(own?.kind).toBe("agent");
  expect(own?.meters.filter((m) => m.what === "requests").map((m) => [m.window, m.used, m.limit])).toEqual([
    ["minute", 3, 120],
    ["tenMinutes", 3, 1_000],
  ]);
  // Reading took nothing from the windows.
  expect(((await (await b(quota)).json()) as typeof read).sources[0]?.meters[0]?.used).toBe(3);

  // Its ten minutes run out: `/mcp` refuses it until the window ends.
  const tenMinutes = mcpTenMinutes(null, 1_000);
  for (let i = 0; i < tenMinutes.limit; i++) {
    await t.adapters.rateLimiter.consume(mcpQuotaKeys(`agent:${agentId}`).tenMinutes, tenMinutes);
  }
  expect((await list(made.token)).status).toBe(429);
  const spent = (await (await b(quota)).json()) as typeof read;
  expect(spent.sources[0]?.meters.find((m) => m.window === "tenMinutes")).toMatchObject({ used: 1_000, limited: true });

  const other = await joinByInvitation(t, b, orgId, "bia@example.com");
  expect((await other(quota)).status).toBe(403);
  expect((await other(`${quota}/reset`, { json: {} })).status).toBe(403);
  expect((await list(made.token)).status).toBe(429);

  const reset = await b(`${quota}/reset`, { json: {} });
  expect(reset.status).toBe(200);
  const after = (await reset.json()) as typeof read;
  expect(after.sources[0]?.meters.every((m) => m.used === 0 && !m.limited)).toBe(true);
  expect((await list(made.token)).status).toBe(200);
  const audit = await t.db
    .select()
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.orgId, orgId), eq(schema.auditLog.action, "external_agent.quota_reset")));
  expect(audit).toHaveLength(1);
  expect(audit[0]?.targetId).toBe(agentId);
});

test("an integration app's calls and posts, and their reset, for who manages connectors", async () => {
  const { b, orgId, channelId } = await start();
  const org = `/api/app/organizations/${orgId}`;
  const made = (await (
    await b(`${org}/integration-apps`, {
      json: { name: "Support bot", color: "teal", channels: [{ channelId, canPost: true }] },
    })
  ).json()) as { app: { id: string }; token: string };
  const v1 = (path: string, init: { json?: unknown } = {}) =>
    t.app.request(`/api/v1${path}`, {
      method: init.json ? "POST" : "GET",
      headers: { authorization: `Bearer ${made.token}`, ...(init.json ? { "content-type": "application/json" } : {}) },
      ...(init.json ? { body: JSON.stringify(init.json) } : {}),
    });
  expect((await v1("/channels")).status).toBe(200);
  expect((await v1("/messages", { json: { channel_id: channelId, text: "Order 42 shipped" } })).status).toBe(201);

  const quota = `${org}/integration-apps/${made.app.id}/quota`;
  const read = (await (await b(quota)).json()) as { meters: Meter[] };
  expect(read.meters.map((m) => [m.what, m.window, m.used, m.limit])).toEqual([
    ["requests", "minute", 2, 120],
    ["requests", "tenMinutes", 2, 1_000],
    ["posts", "minute", 1, 30],
    ["posts", "tenMinutes", 1, 200],
  ]);
  expect(read.meters.every((m) => m.resetsAt !== null)).toBe(true);

  const other = await joinByInvitation(t, b, orgId, "bia@example.com");
  expect((await other(quota)).status).toBe(403);
  expect((await other(`${quota}/reset`, { json: {} })).status).toBe(403);

  const reset = await b(`${quota}/reset`, { json: {} });
  expect(reset.status).toBe(200);
  expect(((await reset.json()) as typeof read).meters.every((m) => m.used === 0 && m.resetsAt === null)).toBe(true);

  const doc = (await (await t.app.request("/api/openapi.json")).json()) as { paths: Record<string, unknown> };
  for (const path of [
    "/app/organizations/{orgId}/integration-apps/{appId}/quota",
    "/app/organizations/{orgId}/integration-apps/{appId}/quota/reset",
    "/app/organizations/{orgId}/external-agents/{agentId}/quota",
    "/app/organizations/{orgId}/external-agents/{agentId}/quota/reset",
  ]) {
    expect(doc.paths[path]).toBeDefined();
  }
});
