import type { RateLimiter } from "@agenteschat/adapters";
import { and, asc, type Database, eq, isNull, schema } from "@agenteschat/db";
import { recordAudit } from "../audit";
import { mcpCallsPer10Min } from "../limits";
import {
  mcpQuota,
  mcpTenMinutes,
  type QuotaKey,
  type QuotaMeter,
  quotaSnapshot,
  readQuota,
  resetQuota,
} from "../quota";
import { managedExternalAgent, requireChange } from "./manage";
import { EXTERNAL_RATE } from "./traffic";

const { appGrants } = schema;

export interface ExternalQuotaDeps {
  db: Database;
  rateLimiter: RateLimiter;
  /** The server's `APPS_MCP_CALLS_PER_10_MIN`, where the workspace has no number of its own. */
  mcpCallsPer10Min: number;
}

/** One caller's limits: the agent itself (its own token and its posts), or an OAuth connection made as it. */
export interface ExternalQuotaSource {
  kind: "agent" | "connection";
  /** The connection's grant id; null for the agent itself. */
  id: string | null;
  /** The connection's app name; null for the agent itself. */
  name: string | null;
  meters: QuotaMeter[];
}

export interface ExternalAgentQuota {
  sources: ExternalQuotaSource[];
}

/** Its own token's `/mcp` keys and what it posts, by any credential (`external:pm|pd:<agentId>`). */
const agentKeys = (agentId: string, tenMinutes: number): QuotaKey[] => [
  ...mcpQuota(`agent:${agentId}`, tenMinutes),
  { key: `external:pm:${agentId}`, what: "posts", window: "minute", limit: EXTERNAL_RATE.postsMinute.limit },
  { key: `external:pd:${agentId}`, what: "posts", window: "day", limit: EXTERNAL_RATE.postsDay.limit },
];

/** The live OAuth connections made as the agent: each grant is its own `/mcp` caller. */
const connectionsOf = (db: Database, orgId: string, agentId: string) =>
  db
    .select({ id: appGrants.id, name: appGrants.displayName })
    .from(appGrants)
    .where(and(eq(appGrants.orgId, orgId), eq(appGrants.agentId, agentId), isNull(appGrants.revokedAt)))
    .orderBy(asc(appGrants.consentedAt));

const tenMinutesOf = async (deps: ExternalQuotaDeps, orgId: string) =>
  mcpTenMinutes(await mcpCallsPer10Min(deps.db, orgId), deps.mcpCallsPer10Min).limit;

async function quotaOf(deps: ExternalQuotaDeps, orgId: string, agentId: string): Promise<ExternalAgentQuota> {
  const tenMinutes = await tenMinutesOf(deps, orgId);
  const connections = await connectionsOf(deps.db, orgId, agentId);
  const sources: ExternalQuotaSource[] = [
    { kind: "agent", id: null, name: null, meters: await readQuota(deps.rateLimiter, agentKeys(agentId, tenMinutes)) },
  ];
  for (const c of connections) {
    sources.push({
      kind: "connection",
      id: c.id,
      name: c.name,
      meters: await readQuota(deps.rateLimiter, mcpQuota(c.id, tenMinutes)),
    });
  }
  return { sources };
}

/**
 * How much of its limits an external agent used (ADR 0281 addendum of 2026-12-14): `/mcp` per minute and per ten minutes for its
 * own token and for each connection made as it, and its posts. For whoever manages it (`managedExternalAgent`); read
 * without taking anything from the windows.
 */
export async function externalAgentQuota(
  deps: ExternalQuotaDeps,
  actorId: string,
  orgId: string,
  agentId: string,
): Promise<ExternalAgentQuota> {
  await managedExternalAgent(deps.db, actorId, orgId, agentId);
  return quotaOf(deps, orgId, agentId);
}

/**
 * "Reset quota": ends the open windows of this agent's limits, its own token's, its connections' and its posts', and
 * no one else's. Gated as a change to its credentials (`requireChange`), audited `external_agent.quota_reset` with the
 * counts it had.
 */
export async function resetExternalAgentQuota(
  deps: ExternalQuotaDeps,
  actorId: string,
  orgId: string,
  agentId: string,
): Promise<ExternalAgentQuota> {
  await requireChange(deps.db, actorId, orgId, agentId);
  await managedExternalAgent(deps.db, actorId, orgId, agentId);
  const before = await quotaOf(deps, orgId, agentId);
  const tenMinutes = await tenMinutesOf(deps, orgId);
  const keys = [
    ...agentKeys(agentId, tenMinutes),
    ...before.sources.flatMap((s) => (s.kind === "connection" && s.id ? mcpQuota(s.id, tenMinutes) : [])),
  ];
  await resetQuota(deps.rateLimiter, keys);
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "external_agent.quota_reset",
    target: { type: "agent", id: agentId },
    details: {
      ...quotaSnapshot(before.sources.flatMap((s) => s.meters)),
      connections: before.sources.length - 1,
    },
  });
  return quotaOf(deps, orgId, agentId);
}
