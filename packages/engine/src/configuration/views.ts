import { and, desc, eq, gt, isNull, lt, or } from "@agenteschat/db";
import { z } from "zod";
import {
  auditSource,
  type ConfigDeps,
  configEnabled,
  managedConfigurationSource,
  objects,
  type Principal,
  type Publisher,
  plans,
  publishedSource,
  type Resource,
  resources,
  revisions,
  type Source,
  summary,
  unavailable,
  validate,
} from "./access";
import { type ConfigManifest, configKinds, readPackage, resourceKey, type SourceResource } from "./contract";
import { compareManifest, currentCatalog, identity, live, planView, readConfigurationPlan } from "./plan";
import { readObject } from "./uploads";

export function publicItem(r: Resource) {
  return {
    resourceId: r.id,
    id: r.externalId,
    name: r.name,
    description: r.description,
    kind: r.kind,
    version: r.version,
    requirements: r.requirements,
    state: r.retiredAt ? ("retired" as const) : ("active" as const),
    updatedAt: r.updatedAt.toISOString(),
  };
}
const page = z.coerce.number().int().min(1).max(100).default(50);
const catalogQuery = z.strictObject({
  q: z.string().trim().max(120).optional(),
  kind: z.enum(configKinds).optional(),
  state: z.enum(["active", "retired", "all"]).default("active"),
  limit: page,
  cursor: z.uuid().optional(),
});
const historyQuery = z.strictObject({ limit: page, cursor: z.coerce.number().int().positive().optional() });
export async function sourceStatus(deps: ConfigDeps, s: Source, external = false) {
  const all = live(await currentCatalog(deps.db, s));
  const pending = await deps.db
    .select({
      id: plans.id,
      approved: plans.approvedAt,
      createdAt: plans.createdAt,
      expiresAt: plans.expiresAt,
      preview: plans.preview,
    })
    .from(plans)
    .where(
      and(
        eq(plans.sourceId, s.id),
        eq(plans.tokenVersion, s.tokenVersion),
        eq(plans.baseRevision, s.revision),
        gt(plans.expiresAt, new Date()),
        isNull(plans.appliedRevision),
      ),
    )
    .orderBy(desc(plans.createdAt));
  const counts = Object.fromEntries(configKinds.map((kind) => [kind, all.filter((r) => r.kind === kind).length]));
  const status = {
    id: s.id,
    revision: s.revision,
    enabled: s.enabled,
    lastSyncAt: s.lastSyncAt?.toISOString() ?? null,
    counts,
  };
  const reviews = pending.map((row) => {
    const diff = row.preview as { requiredApprovals: unknown[]; conflicts: unknown[] };
    return {
      id: row.id,
      approved: !!row.approved,
      reviewRequired: diff.requiredApprovals.length > 0,
      conflicts: diff.conflicts.length,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
    };
  });
  if (external) return { ...status, pending: reviews };
  return { ...summary(s), counts, pending: reviews };
}
export async function sourceCatalog(deps: ConfigDeps, s: Source, raw: unknown) {
  const { q, kind, state: resourceState, limit, cursor } = validate(catalogQuery, raw);
  const term = q?.toLowerCase();
  let rows = await currentCatalog(deps.db, s);
  rows = rows.filter(
    (r) =>
      (!kind || r.kind === kind) &&
      (resourceState === "all" || (resourceState === "active" ? !r.retiredAt : !!r.retiredAt)) &&
      (!term || [r.name, r.externalId, r.description].some((text) => text?.toLowerCase().includes(term))),
  );
  const start = cursor ? rows.findIndex((r) => r.id === cursor) + 1 : 0;
  if (cursor && !start) throw unavailable();
  const items = rows.slice(start, start + limit).map(publicItem);
  return { items, nextCursor: start + limit < rows.length ? (items.at(-1)?.resourceId ?? null) : null };
}
export async function sourceHistory(deps: ConfigDeps, s: Source, raw: unknown) {
  const { limit, cursor } = validate(historyQuery, raw);
  const rows = await deps.db
    .select({
      revision: revisions.revision,
      label: revisions.label,
      digest: revisions.digest,
      summary: revisions.summary,
      createdAt: revisions.createdAt,
    })
    .from(revisions)
    .where(
      and(
        eq(revisions.sourceId, s.id),
        eq(revisions.orgId, s.orgId),
        cursor ? lt(revisions.revision, cursor) : undefined,
      ),
    )
    .orderBy(desc(revisions.revision))
    .limit(limit + 1);
  return {
    items: rows.slice(0, limit).map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
    nextCursor: rows.length > limit ? (rows[limit - 1]?.revision ?? null) : null,
  };
}
export async function sourceItem(deps: ConfigDeps, s: Source, resourceId: string, external = false) {
  if (!z.uuid().safeParse(resourceId).success) throw unavailable();
  const [row] = await deps.db
    .select()
    .from(resources)
    .where(and(eq(resources.orgId, s.orgId), eq(resources.sourceId, s.id), eq(resources.id, resourceId)));
  if (!row) throw unavailable();
  if (external || row.retiredAt) return publicItem(row);
  return { ...publicItem(row), ...(await detail(deps, s, row.spec as SourceResource)) };
}
async function detail(deps: ConfigDeps, s: Source, spec: SourceResource) {
  if (spec.kind === "mcp-server") return { spec, files: null };
  const [obj] = await deps.db
    .select()
    .from(objects)
    .where(
      and(
        eq(objects.orgId, s.orgId),
        eq(objects.sourceId, s.id),
        eq(objects.digest, spec.digest),
        or(isNull(objects.expiresAt), gt(objects.expiresAt, new Date())),
      ),
    );
  if (!obj) return { spec, files: null };
  const packageFiles = readPackage(await readObject(deps, s, obj));
  return {
    spec,
    files: packageFiles.files.map((f) =>
      "content" in f ? f : { path: f.path, bytes: Buffer.byteLength(f.base64, "base64") },
    ),
  };
}
export async function inspectPlan(deps: ConfigDeps, who: Principal, id: string, planId: string, key?: string) {
  const s = await managedConfigurationSource(deps.db, who, id);
  const plan = await readConfigurationPlan(deps.db, s, planId);
  const manifest = plan.manifest as ConfigManifest;
  const all = await currentCatalog(deps.db, s);
  if (key) {
    const before = live(all).find((r) => identity(r) === key)?.spec as SourceResource | undefined;
    const after = manifest.resources.find((r) => resourceKey(r) === key);
    if (!before && !after) throw unavailable();
    return {
      before: before ? await detail(deps, s, before) : null,
      after: after ? await detail(deps, s, after) : null,
    };
  }
  const { diff } = await compareManifest(deps.db, s, manifest, all);
  return { ...planView(plan, diff), approved: !!plan.approvedBy, revision: manifest.revision };
}
export async function declinePlan(deps: ConfigDeps, who: Principal, id: string, planId: string) {
  return deps.db.transaction(async (tx) => {
    const s = await managedConfigurationSource(tx, who, id, true);
    const plan = await readConfigurationPlan(tx, s, planId);
    await tx.delete(plans).where(eq(plans.id, plan.id));
    await auditSource(tx, s, who, "declined", { plan: plan.id });
    return { declined: true };
  });
}
export async function publisherRead(
  deps: ConfigDeps,
  id: string,
  auth: Publisher,
  section: string,
  query: unknown,
  resourceId?: string,
) {
  configEnabled(deps);
  const s = await publishedSource(deps.db, id, auth, ["read"]);
  if (section === "status") return sourceStatus(deps, s, true);
  if (section === "history") return sourceHistory(deps, s, query);
  if (section === "resources")
    return resourceId ? sourceItem(deps, s, resourceId, true) : sourceCatalog(deps, s, query);
  throw unavailable();
}
