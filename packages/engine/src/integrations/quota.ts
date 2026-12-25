import type { RateLimiter } from "@agenteschat/adapters";
import { and, type Database, eq, schema } from "@agenteschat/db";
import { recordAudit } from "../audit";
import { NotFoundError } from "../errors";
import { requireChangePermission, requirePermission } from "../organizations";
import { type QuotaKey, type QuotaMeter, quotaSnapshot, readQuota, resetQuota } from "../quota";
import { INTEGRATION_RATE } from "./traffic";

const { integrationApps } = schema;

export interface IntegrationQuotaDeps {
  db: Database;
  rateLimiter: RateLimiter;
}

export interface IntegrationAppQuota {
  meters: QuotaMeter[];
}

/** The app's keys (`consumeIntegration`): its calls (`/api/v1` and `/mcp`) and its posts, per minute and per ten minutes. */
const appKeys = (appId: string): QuotaKey[] => [
  { key: `integration:m:${appId}`, what: "requests", window: "minute", limit: INTEGRATION_RATE.callsMinute.limit },
  { key: `integration:t:${appId}`, what: "requests", window: "tenMinutes", limit: INTEGRATION_RATE.calls10Min.limit },
  { key: `integration:pm:${appId}`, what: "posts", window: "minute", limit: INTEGRATION_RATE.postsMinute.limit },
  { key: `integration:pt:${appId}`, what: "posts", window: "tenMinutes", limit: INTEGRATION_RATE.posts10Min.limit },
];

async function requireApp(db: Database, orgId: string, appId: string) {
  const [row] = await db
    .select({ id: integrationApps.id })
    .from(integrationApps)
    .where(and(eq(integrationApps.orgId, orgId), eq(integrationApps.id, appId)));
  if (!row) throw new NotFoundError("App not found", "integration.not_found");
}

/**
 * How much of its limits an integration app used (ADR 0251 addendum of 2026-12-14), for who may `manage_connectors`;
 * read without taking anything from the windows.
 */
export async function integrationAppQuota(
  deps: IntegrationQuotaDeps,
  actorId: string,
  orgId: string,
  appId: string,
): Promise<IntegrationAppQuota> {
  await requirePermission(deps.db, actorId, orgId, "manage_connectors");
  await requireApp(deps.db, orgId, appId);
  return { meters: await readQuota(deps.rateLimiter, appKeys(appId)) };
}

/** "Reset quota": ends the open windows of this app's limits and no other's, audited `integration_app.quota_reset`. */
export async function resetIntegrationAppQuota(
  deps: IntegrationQuotaDeps,
  actorId: string,
  orgId: string,
  appId: string,
): Promise<IntegrationAppQuota> {
  await requireChangePermission(deps.db, actorId, orgId, "manage_connectors");
  await requireApp(deps.db, orgId, appId);
  const keys = appKeys(appId);
  const before = await readQuota(deps.rateLimiter, keys);
  await resetQuota(deps.rateLimiter, keys);
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "integration_app.quota_reset",
    target: { type: "integration_app", id: appId },
    details: quotaSnapshot(before),
  });
  return { meters: await readQuota(deps.rateLimiter, keys) };
}
