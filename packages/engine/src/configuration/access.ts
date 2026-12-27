import type { BlobStoreResolver } from "@agenteschat/adapters";
import { and, type Database, desc, type Executor, eq, isNull, or, schema, type Transaction } from "@agenteschat/db";
import { z } from "zod";
import { recordAudit } from "../audit";
import { randomToken, sha256 } from "../crypto";
import { can, getMembership } from "../organizations";
import { workRefusal } from "../standing";
import { ConfigError, type ConfigScope, configScopes } from "./contract";

export const {
  configurationSources: sources,
  configurationPlans: plans,
  configurationObjects: objects,
  configurationResources: resources,
  configurationBindings: bindings,
  configurationRevisions: revisions,
} = schema;
export type Source = typeof sources.$inferSelect;
export type Resource = typeof resources.$inferSelect;
export type Plan = typeof plans.$inferSelect;
export interface ConfigDeps {
  db: Database;
  blobs: BlobStoreResolver;
  enabled?: boolean;
  hub?: import("../machine-hub").MachineCaller;
  observe?: (counts: { conflicts?: number; changes?: number; stagedBytes?: number; unavailable?: number }) => void;
}
export type Principal = { orgId: string; userId: string };
export type Publisher = { token: string };
export const resourcePolicy = z.strictObject({
  sharing: z.enum(["private", "ask", "trusted", "anywhere"]).default("private"),
  trustedChannels: z.array(z.uuid()).max(100).default([]),
});
export type ResourcePolicy = z.output<typeof resourcePolicy>;
export const sourceName = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\r\n\t]+$/);
export const createSourceInput = z.strictObject({
  name: sourceName,
  scope: z.enum(["personal", "workspace"]).default("personal"),
});
export const updateSourceInput = z.strictObject({
  name: sourceName.optional(),
  enabled: z.boolean().optional(),
  policy: resourcePolicy.optional(),
});
export const issueTokenInput = z.strictObject({
  scopes: z.array(z.enum(configScopes)).min(1).max(configScopes.length),
  days: z.number().int().min(1).max(90).default(30),
});
export const unavailable = () => new ConfigError("not_found", "Configuration source not found.", 404);
export const denied = () => new ConfigError("not_allowed", "Not allowed for this source.", 403);
export const unauthorized = () =>
  new ConfigError("invalid_credential", "Use a current credential issued for this source.", 401);
export const collision = (message: string) => new ConfigError("conflict", message, 409);
export const stale = () => new ConfigError("stale_revision", "The source changed. Request a new plan.", 409);
export function configEnabled(deps: ConfigDeps) {
  if (deps.enabled === false || process.env.EDUCUP_CONFIGURATION_SOURCES === "off")
    throw new ConfigError("disabled", "Configuration sync is disabled.", 503);
}
export function validate<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
  const parsed = schema.safeParse(body);
  if (!parsed.success)
    throw new ConfigError(
      "invalid_request",
      "Check the request and remove unknown fields.",
      400,
      parsed.error.issues[0]?.path.map(String).join("."),
    );
  return parsed.data;
}
export async function activeMember(db: Executor, who: Principal) {
  const member = await getMembership(db, who.userId, who.orgId, { fresh: true });
  if (!member || !can(member, "read") || workRefusal(member.standing)) throw unavailable();
  return member;
}
export async function managedConfigurationSource(
  db: Executor,
  who: Principal,
  id: string,
  lock = false,
  history = false,
) {
  if (!z.uuid().safeParse(id).success) throw unavailable();
  const member = await activeMember(db, who);
  const query = db
    .select()
    .from(sources)
    .where(
      and(
        eq(sources.orgId, who.orgId),
        eq(sources.id, id),
        history ? undefined : isNull(sources.disconnectedAt),
        or(
          eq(sources.ownerUserId, who.userId),
          can(member, "manage_agents") ? eq(sources.scope, "workspace") : undefined,
        ),
      ),
    );
  const [source] = await (lock ? query.for("update") : query);
  if (!source) throw unavailable();
  return source;
}
export function checkScopes(source: Source, required: ConfigScope[]) {
  if (!required.every((s) => source.tokenScopes.includes(s)))
    throw new ConfigError("insufficient_scope", "Rotate the credential with the required scopes.", 403);
}
/** Always reauthorize on the live connection in the same transaction as a state change.
 * An expired grant, suspended account or former workspace manager cannot publish. */
export async function publishedSource(
  db: Executor,
  id: string,
  auth: Publisher,
  required: ConfigScope[],
  lock = false,
) {
  if (!auth.token.startsWith("ecs_") || auth.token.length > 128 || !z.uuid().safeParse(id).success)
    throw unauthorized();
  const query = db
    .select()
    .from(sources)
    .where(
      and(
        eq(sources.id, id),
        eq(sources.tokenHash, sha256(auth.token)),
        isNull(sources.disconnectedAt),
        eq(sources.kind, "push"),
      ),
    );
  const [source] = await (lock ? query.for("update") : query);
  if (!source?.tokenIssuerId || !source.tokenExpiresAt || source.tokenExpiresAt.getTime() <= Date.now())
    throw unauthorized();
  const membership = await getMembership(db, source.tokenIssuerId, source.orgId, { fresh: true });
  if (
    !membership ||
    !can(membership, "read") ||
    workRefusal(membership.standing) ||
    (source.scope === "personal" ? source.ownerUserId !== source.tokenIssuerId : !can(membership, "manage_agents"))
  )
    throw unauthorized();
  checkScopes(source, required);
  if (!source.enabled) throw new ConfigError("paused", "The source is paused.", 409);
  return source;
}
export function summary(s: Source) {
  return {
    id: s.id,
    name: s.name,
    scope: s.scope,
    kind: s.kind,
    ownerUserId: s.ownerUserId,
    revision: s.revision,
    enabled: s.enabled,
    lastSyncAt: s.lastSyncAt?.toISOString() ?? null,
    disconnectedAt: s.disconnectedAt?.toISOString() ?? null,
    policy: resourcePolicy.parse(s.policy),
    credential: s.tokenHash ? { expiresAt: s.tokenExpiresAt?.toISOString(), scopes: s.tokenScopes } : null,
  };
}
export async function auditSource(
  tx: Executor,
  source: Source,
  who: Principal | null,
  event: string,
  details: Record<string, unknown> = {},
) {
  await recordAudit(tx, {
    orgId: source.orgId,
    actor: who ? { type: "person", id: who.userId } : { type: "system", id: null },
    action: "configuration." + event,
    target: { type: "configuration_source", id: source.id },
    details,
  });
}
export async function createSourceRow(
  tx: Transaction,
  who: Principal,
  name: string,
  scope: "personal" | "workspace",
  kind: "push" | "copy",
) {
  const member = await activeMember(tx, who);
  if (scope === "workspace" && !can(member, "manage_agents")) throw denied();
  const [s] = await tx
    .insert(sources)
    .values({
      orgId: who.orgId,
      ownerUserId: scope === "personal" ? who.userId : null,
      createdByUserId: who.userId,
      name,
      scope,
      kind,
    })
    .returning();
  if (!s) throw unavailable();
  await auditSource(tx, s, who, "created", { scope, kind });
  return s;
}
export async function createConfigurationSource(deps: ConfigDeps, who: Principal, raw: unknown) {
  configEnabled(deps);
  const { name, scope } = validate(createSourceInput, raw);
  return deps.db.transaction(async (tx) => summary(await createSourceRow(tx, who, name, scope, "push")));
}
export async function listConfigurationSources(deps: ConfigDeps, who: Principal) {
  const m = await activeMember(deps.db, who);
  const team = can(m, "manage_agents");
  const all = await deps.db
    .select()
    .from(sources)
    .where(
      and(
        eq(sources.orgId, who.orgId),
        or(eq(sources.ownerUserId, who.userId), team ? eq(sources.scope, "workspace") : undefined),
      ),
    )
    .orderBy(desc(sources.updatedAt), desc(sources.id));
  return {
    canManageWorkspace: team,
    available: deps.enabled !== false && process.env.EDUCUP_CONFIGURATION_SOURCES !== "off",
    sources: all.map(summary),
  };
}
export async function updateConfigurationSource(deps: ConfigDeps, who: Principal, id: string, raw: unknown) {
  const data = validate(updateSourceInput, raw);
  return deps.db.transaction(async (tx) => {
    const s = await managedConfigurationSource(tx, who, id, true);
    const [changed] = await tx
      .update(sources)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(sources.id, s.id))
      .returning();
    if (!changed) throw unavailable();
    if (data.policy || data.enabled !== undefined)
      await tx.delete(plans).where(and(eq(plans.sourceId, id), isNull(plans.appliedRevision)));
    await auditSource(tx, s, who, "updated", { policyChanged: !!data.policy, enabled: changed.enabled });
    return summary(changed);
  });
}
export async function issueConfigurationToken(deps: ConfigDeps, who: Principal, id: string, raw: unknown | null) {
  const data = raw === null ? null : validate(issueTokenInput, raw);
  if (data) configEnabled(deps);
  return deps.db.transaction(async (tx) => {
    const s = await managedConfigurationSource(tx, who, id, true);
    if (s.kind !== "push") throw denied();
    const token = data ? "ecs_" + randomToken(32) : null;
    const validUntil = data ? new Date(Date.now() + data.days * 86400_000) : null;
    await tx
      .update(sources)
      .set({
        tokenHash: token ? sha256(token) : null,
        tokenScopes: [...new Set(data?.scopes ?? [])],
        tokenVersion: s.tokenVersion + 1,
        tokenExpiresAt: validUntil,
        tokenIssuerId: data ? who.userId : null,
        updatedAt: new Date(),
      })
      .where(eq(sources.id, s.id));
    await tx.delete(plans).where(and(eq(plans.sourceId, id), isNull(plans.appliedRevision)));
    await auditSource(tx, s, who, data ? "credential_rotated" : "credential_revoked");
    return { token, expiresAt: validUntil?.toISOString() ?? null };
  });
}
