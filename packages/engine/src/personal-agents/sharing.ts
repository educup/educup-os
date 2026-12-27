import { and, type Database, type Executor, eq, rowsOf, schema, sql } from "@agenteschat/db";
import { z } from "zod";
import { recordAudit } from "../audit";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { can, requireActiveMembership } from "../organizations";
import type { ToolGateway } from "../tools/gateway";
import { accessWithNeeds, freshGrantedKeys, isAllowed } from "../tools/scopes";
import { toolOriginOf } from "../tools/tool-origins";
import type { ToolDefinition } from "../tools/types";
import { computerSourced } from "./computer";
import { lockAudience, ownerReadsSql } from "./reach";

const policy = z
  .strictObject({
    mode: z.enum(["private", "ask", "trusted", "anywhere"]),
    channelIds: z.array(z.uuid()).max(500),
  })
  .refine((p) => p.mode === "trusted" || !p.channelIds.length);
const overrides = z.record(z.string().min(1).max(800), policy);
const revision = z.int().nonnegative();
const edit = z.strictObject({ revision, policy, overrides });
const cap = z.strictObject({ revision, limit: policy.nullable() });
type Policy = z.infer<typeof policy>;
const privatePolicy: Policy = { mode: "private", channelIds: [] };
type RuleSet = { policy: Policy; overrides: Record<string, Policy>; limit: Policy | null };
export interface SharingSource {
  configuration?: import("../configuration/runtime").Receipt;
  path: string[];
  name: string;
  scope: string;
  connectionId: string | null;
  needs?: ToolDefinition["needs"];
}
export function sharingSource(tool: ToolDefinition): SharingSource | null {
  const origin = toolOriginOf(tool);
  if (!origin?.trusted) return null;
  const { name, scope, needs } = tool;
  const connectionId = tool.connectionId ?? null;
  let path: string[];
  if (connectionId && tool.ownerUserId) {
    const category = tool.connector?.via === "mcp" || origin.source === "mcp" ? "mcp" : "apps";
    path = [category, `${category}:${connectionId}`];
  } else if (computerSourced(tool)) {
    path = [origin.source === "sandbox" ? "code" : origin.source === "devices" ? "devices" : "browsers"];
  } else return null;
  path.push(`${path.at(-1)}:${origin.source}:${name}`);
  return { path, name, scope, connectionId, ...(needs ? { needs } : {}) };
}

// An override replaces its nearest inherited rule. Every source and the administrative ceiling must agree.
export function sharingDestination(settings: RuleSet, paths: string[][], channelId: string) {
  if (!paths.length) return "private";
  const rules = paths.map(
    (path) =>
      path
        .map((k) => settings.overrides[k])
        .filter(Boolean)
        .at(-1) ?? settings.policy,
  );
  if (settings.limit) rules.push(settings.limit);
  if (rules.some((p) => p.mode === "private" || (p.mode === "trusted" && !p.channelIds.includes(channelId))))
    return "private";
  return rules.some((p) => p.mode === "ask") ? "ask" : "channel";
}
type Scope = { orgId: string; agentId: string };
const { sharingPolicies: settings } = schema;
const whereSharing = ({ orgId, agentId }: Scope) => and(eq(settings.orgId, orgId), eq(settings.agentId, agentId));
export async function sharingRules(db: Executor, s: Scope) {
  const [row] = await db.select().from(settings).where(whereSharing(s));
  return {
    revision: row?.revision ?? 0,
    policy: policy.parse(row?.policy ?? privatePolicy),
    overrides: overrides.parse(row?.overrides ?? {}),
    limit: row?.limit ? policy.parse(row.limit) : null,
  };
}
async function sharingCatalog(db: Database, tools: ToolGateway | undefined, s: Scope, owner: string) {
  const index = new Map<string, { id: string; title: string; parentId: string | null }>();
  if (!tools) return [];
  const keys = await freshGrantedKeys(db, s.orgId, s.agentId);
  const all = await tools.every({ db, ...s, runId: "", channelId: "", threadRootId: "", triggerMessageId: "" });
  for (const tool of all) {
    const source = sharingSource(tool);
    if (!source || (source.connectionId && tool.ownerUserId !== owner) || !isAllowed(accessWithNeeds(keys, tool).state))
      continue;
    source.path.forEach((id, i) => {
      const title =
        i === 0
          ? id
          : i === source.path.length - 1
            ? (tool.connector?.tool ?? tool.name)
            : (tool.connectorLabel ?? tool.connector?.key ?? tool.name);
      index.set(id, { id, title, parentId: source.path[i - 1] ?? null });
    });
  }
  return [...index.values()];
}
export async function manageSharing(
  db: Database,
  tools: ToolGateway | undefined,
  actorId: string,
  s: Scope,
  action: "get" | "policy" | "limit",
  body: unknown,
) {
  const actor = await requireActiveMembership(db, actorId, s.orgId);
  const [agent] = rowsOf<{ owner: string; external: boolean }>(
    await db.execute(
      sql`select owner_user_id as owner,external from agents where org_id=${s.orgId}::uuid and id=${s.agentId}::uuid and scope='personal' and deleted_at is null and archived_at is null`,
    ),
  );
  if (!agent || agent.external) throw new NotFoundError();
  const canEdit = agent.owner === actorId,
    canLimit = can(actor, "administrator");
  if ((!canEdit && !canLimit) || (action === "policy" && !canEdit) || (action === "limit" && !canLimit))
    throw new ForbiddenError();
  const sources = canEdit ? await sharingCatalog(db, tools, s, actorId) : [];
  const channels = rowsOf<{ id: string; name: string }>(
    await db.execute(
      sql`select c.id,c.name from channels c where c.org_id=${s.orgId}::uuid and c.kind='channel' and c.archived_at is null and ${ownerReadsSql("c", sql`${actorId}`)} order by c.name`,
    ),
  );
  return db.transaction(async (tx) => {
    await lockAudience(tx, s.orgId);
    const fresh = await requireActiveMembership(tx as Database, actorId, s.orgId);
    if (can(fresh, "administrator") !== canLimit) throw new ForbiddenError();
    const current = await sharingRules(tx, s);
    const ids = new Set(sources.map((t) => t.id));
    if (action !== "get") {
      const input = action === "policy" ? edit.parse(body) : cap.parse(body);
      if (input.revision !== current.revision) throw new ConflictError("Settings changed");
      const allowed = new Set(channels.map((c) => c.id));
      const selected =
        "policy" in input ? [input.policy, ...Object.values(input.overrides)] : input.limit ? [input.limit] : [];
      if (selected.some((rule) => rule.channelIds.some((id) => !allowed.has(id))))
        throw new ValidationError("Unknown destination");
      if ("overrides" in input) {
        if (Object.keys(input.overrides).some((k) => !ids.has(k))) throw new ValidationError("Unknown source");
        for (const [key, rule] of Object.entries(current.overrides)) if (!ids.has(key)) input.overrides[key] = rule;
      }
      const patch = { ...input, revision: input.revision + 1 };
      await tx
        .insert(settings)
        .values({ ...s, ...patch })
        .onConflictDoUpdate({ target: [settings.orgId, settings.agentId], set: patch });
      await recordAudit(tx, {
        orgId: s.orgId,
        actor: { type: "person", id: actorId },
        action: `agent.sharing_${action}`,
        target: { type: "agent", id: s.agentId },
        details: { revision: patch.revision },
      });
      Object.assign(current, patch);
    }
    // Private tool names and other people's private channels are never exposed to admins or to owners.
    const visibleSharing = (p: Policy) => ({
      ...p,
      channelIds: p.channelIds.filter((id) => channels.some((c) => c.id === id)),
    });
    return {
      revision: current.revision,
      canEdit,
      canLimit,
      sources,
      channels,
      policy: canEdit ? visibleSharing(current.policy) : privatePolicy,
      overrides: canEdit
        ? Object.fromEntries(
            Object.entries(current.overrides)
              .filter(([key]) => ids.has(key))
              .map(([key, rule]) => [key, visibleSharing(rule)]),
          )
        : {},
      limit: current.limit ? visibleSharing(current.limit) : null,
    };
  });
}
