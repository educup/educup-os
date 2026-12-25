import { afterEach, describe, expect, test } from "bun:test";
import { createMemoryRateLimiter, type RateLimiter } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  createExternalAgent,
  createIntegrationApp,
  EXTERNAL_RATE,
  externalAgentQuota,
  INTEGRATION_RATE,
  integrationAppQuota,
  MCP_RATE,
  mcpQuotaKeys,
  mcpTenMinutes,
  resetExternalAgentQuota,
  resetIntegrationAppQuota,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/**
 * Seeing and resetting a caller's limits (ADR 0281 and 0251 addenda of 2026-12-14): read without taking anything,
 * reset only that agent's or app's windows, for who manages it, in the audit log.
 */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

/** The server's own number, where the workspace set none. */
const TEN_MINUTES = mcpTenMinutes(null, 50);

const PUBLIC_DNS = async () => ["93.184.215.14"];

async function externalAgent(name: string, handle: string) {
  const out = await createExternalAgent(
    { db: f.db, keyWrappers: [f.keyWrapper], resolveHost: PUBLIC_DNS, publicUrl: "https://chat.example.com" },
    f.owner.id,
    f.org.id,
    { name, handle },
  );
  return out.externalAgent.agent.id;
}

async function connectionAs(agentId: string, name: string) {
  const [grant] = await f.db
    .insert(schema.appGrants)
    .values({
      orgId: f.org.id,
      userId: f.owner.id,
      kind: "oauth",
      displayKind: "https",
      displayName: name,
      scopes: ["read", "write"],
      agentId,
    })
    .returning();
  return grant?.id as string;
}

const take = async (limiter: RateLimiter, key: string, rule: { limit: number; windowMs: number }, n: number) => {
  for (let i = 0; i < n; i++) await limiter.consume(key, rule);
};

const audits = (action: string) =>
  f.db
    .select()
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.orgId, f.org.id), eq(schema.auditLog.action, action)));

describe("an external agent's quota", () => {
  test("reads its token's, its connections' and its posts' windows without taking from them", async () => {
    f = await setup();
    const limiter = createMemoryRateLimiter();
    const deps = { db: f.db, rateLimiter: limiter, mcpCallsPer10Min: TEN_MINUTES.limit };
    const nicole = await externalAgent("Nicole", "nicole");
    const grant = await connectionAs(nicole, "ChatGPT");
    const token = mcpQuotaKeys(`agent:${nicole}`);
    await take(limiter, token.minute, MCP_RATE.minute, 7);
    // Refused takes count too: the ten minutes are spent, and the screen says no more than its limit.
    await take(limiter, token.tenMinutes, { ...TEN_MINUTES, limit: 2 }, TEN_MINUTES.limit + 3);
    await take(limiter, `external:pd:${nicole}`, EXTERNAL_RATE.postsDay, 4);
    await take(limiter, mcpQuotaKeys(grant).tenMinutes, TEN_MINUTES, 9);

    const read = await externalAgentQuota(deps, f.owner.id, f.org.id, nicole);
    expect(read.sources.map((s) => [s.kind, s.name])).toEqual([
      ["agent", null],
      ["connection", "ChatGPT"],
    ]);
    const [own, connection] = read.sources;
    const meter = (what: string, window: string) => own?.meters.find((m) => m.what === what && m.window === window);
    expect(meter("requests", "minute")).toMatchObject({ used: 7, limit: 120, limited: false });
    expect(meter("requests", "tenMinutes")).toMatchObject({ used: 50, limit: 50, limited: true });
    expect(meter("posts", "day")).toMatchObject({ used: 4, limit: 2_000, limited: false });
    // Nothing used in a window: none is open, so nothing resets.
    expect(meter("posts", "minute")).toMatchObject({ used: 0, limited: false, resetsAt: null });
    expect(Date.parse(meter("requests", "minute")?.resetsAt ?? "")).toBeGreaterThan(Date.now());
    expect(connection?.id).toBe(grant);
    expect(connection?.meters.find((m) => m.window === "tenMinutes")).toMatchObject({ used: 9 });

    // Reading took nothing.
    expect((await limiter.peek(token.minute))?.count).toBe(7);
    expect((await externalAgentQuota(deps, f.owner.id, f.org.id, nicole)).sources[0]?.meters[0]?.used).toBe(7);
  });

  test("a reset clears that agent's windows only, is audited, and is refused to who can't manage it", async () => {
    f = await setup();
    const limiter = createMemoryRateLimiter();
    const deps = { db: f.db, rateLimiter: limiter, mcpCallsPer10Min: TEN_MINUTES.limit };
    const nicole = await externalAgent("Nicole", "nicole");
    const other = await externalAgent("Grok", "grok");
    const grant = await connectionAs(nicole, "ChatGPT");
    for (const caller of [`agent:${nicole}`, `agent:${other}`, grant]) {
      await take(limiter, mcpQuotaKeys(caller).tenMinutes, TEN_MINUTES, 30);
    }
    await take(limiter, `external:pm:${nicole}`, EXTERNAL_RATE.postsMinute, 3);
    await take(limiter, `external:pm:${other}`, EXTERNAL_RATE.postsMinute, 3);
    await take(limiter, "integration:t:some-app", INTEGRATION_RATE.calls10Min, 2);

    const member = await addMember(f.db, f.org.id, "member", "Mia");
    await expect(resetExternalAgentQuota(deps, member.id, f.org.id, nicole)).rejects.toMatchObject({
      name: "ForbiddenError",
    });
    await expect(externalAgentQuota(deps, member.id, f.org.id, nicole)).rejects.toMatchObject({
      name: "ForbiddenError",
    });
    expect((await limiter.peek(mcpQuotaKeys(`agent:${nicole}`).tenMinutes))?.count).toBe(30);
    expect(await audits("external_agent.quota_reset")).toEqual([]);

    const admin = await addMember(f.db, f.org.id, "admin", "Ada");
    const after = await resetExternalAgentQuota(deps, admin.id, f.org.id, nicole);
    for (const s of after.sources) for (const m of s.meters) expect(m).toMatchObject({ used: 0, resetsAt: null });
    expect(await limiter.peek(mcpQuotaKeys(`agent:${nicole}`).tenMinutes)).toBeNull();
    expect(await limiter.peek(mcpQuotaKeys(grant).tenMinutes)).toBeNull();
    expect(await limiter.peek(`external:pm:${nicole}`)).toBeNull();
    // Another agent's and an app's windows stay as they were.
    expect((await limiter.peek(mcpQuotaKeys(`agent:${other}`).tenMinutes))?.count).toBe(30);
    expect((await limiter.peek(`external:pm:${other}`))?.count).toBe(3);
    expect((await limiter.peek("integration:t:some-app"))?.count).toBe(2);

    const [row] = await audits("external_agent.quota_reset");
    expect(row).toMatchObject({
      actorType: "person",
      actorId: admin.id,
      targetType: "agent",
      targetId: nicole,
      details: { requests: { minute: 0, tenMinutes: 60 }, posts: { minute: 3, day: 0 }, connections: 1 },
    });
  });

  test("an agent that isn't external is not found", async () => {
    f = await setup();
    const deps = { db: f.db, rateLimiter: createMemoryRateLimiter(), mcpCallsPer10Min: TEN_MINUTES.limit };
    await expect(externalAgentQuota(deps, f.owner.id, f.org.id, f.agent.id)).rejects.toMatchObject({
      name: "NotFoundError",
    });
    await expect(resetExternalAgentQuota(deps, f.owner.id, f.org.id, f.agent.id)).rejects.toMatchObject({
      name: "NotFoundError",
    });
  });
});

describe("an integration app's quota", () => {
  const input = () => ({ name: "Support bot", color: "teal", channels: [{ channelId: f.general.id, canPost: true }] });

  test("reads its calls and posts, resets only its own windows, audited, for who manages connectors", async () => {
    f = await setup();
    const limiter = createMemoryRateLimiter();
    const deps = { db: f.db, rateLimiter: limiter, mcpCallsPer10Min: TEN_MINUTES.limit };
    const appDeps = { db: f.db, keyWrappers: [f.keyWrapper], resolveHost: PUBLIC_DNS };
    const { app } = await createIntegrationApp(appDeps, f.owner.id, f.org.id, input());
    const { app: other } = await createIntegrationApp(appDeps, f.owner.id, f.org.id, { ...input(), name: "Relay" });
    await take(limiter, `integration:m:${app.id}`, INTEGRATION_RATE.callsMinute, 5);
    await take(limiter, `integration:t:${app.id}`, INTEGRATION_RATE.calls10Min, 12);
    await take(limiter, `integration:pt:${app.id}`, INTEGRATION_RATE.posts10Min, 2);
    await take(limiter, `integration:t:${other.id}`, INTEGRATION_RATE.calls10Min, 8);

    const read = await integrationAppQuota(deps, f.owner.id, f.org.id, app.id);
    expect(read.meters.map((m) => [m.what, m.window, m.used, m.limit])).toEqual([
      ["requests", "minute", 5, 120],
      ["requests", "tenMinutes", 12, 1_000],
      ["posts", "minute", 0, 30],
      ["posts", "tenMinutes", 2, 200],
    ]);
    expect((await limiter.peek(`integration:m:${app.id}`))?.count).toBe(5);

    const member = await addMember(f.db, f.org.id, "member", "Mia");
    await expect(integrationAppQuota(deps, member.id, f.org.id, app.id)).rejects.toMatchObject({
      name: "ForbiddenError",
    });
    await expect(resetIntegrationAppQuota(deps, member.id, f.org.id, app.id)).rejects.toMatchObject({
      name: "ForbiddenError",
    });
    expect((await limiter.peek(`integration:t:${app.id}`))?.count).toBe(12);

    const after = await resetIntegrationAppQuota(deps, f.owner.id, f.org.id, app.id);
    expect(after.meters.every((m) => m.used === 0 && m.resetsAt === null)).toBe(true);
    expect((await limiter.peek(`integration:t:${other.id}`))?.count).toBe(8);
    const [row] = await audits("integration_app.quota_reset");
    expect(row).toMatchObject({
      actorId: f.owner.id,
      targetType: "integration_app",
      targetId: app.id,
      details: { requests: { minute: 5, tenMinutes: 12 }, posts: { minute: 0, tenMinutes: 2 } },
    });
  });

  test("an app of another workspace, or none, is not found", async () => {
    f = await setup();
    const deps = { db: f.db, rateLimiter: createMemoryRateLimiter(), mcpCallsPer10Min: TEN_MINUTES.limit };
    const missing = crypto.randomUUID();
    await expect(integrationAppQuota(deps, f.owner.id, f.org.id, missing)).rejects.toMatchObject({
      name: "NotFoundError",
    });
    await expect(resetIntegrationAppQuota(deps, f.owner.id, f.org.id, missing)).rejects.toMatchObject({
      name: "NotFoundError",
    });
  });
});
