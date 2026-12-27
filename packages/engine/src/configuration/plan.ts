import { and, asc, type Executor, eq, gt, inArray, isNull, or, schema } from "@agenteschat/db";
import { z } from "zod";
import {
  bindings,
  type ConfigDeps,
  checkScopes,
  collision,
  configEnabled,
  objects,
  type Plan,
  type Publisher,
  plans,
  publishedSource,
  type Resource,
  resources,
  type Source,
  sources,
  stale,
  unavailable,
} from "./access";
import {
  ConfigError,
  type ConfigKind,
  type ConfigManifest,
  configCheck,
  configDigest,
  configLimits,
  parseManifest,
  type ResourceRef,
  refOf,
  requirementsFor,
  resourceKey,
  type SourceResource,
  scopeFor,
  semanticHash,
} from "./contract";

export interface Diff {
  creates: ResourceRef[];
  updates: ResourceRef[];
  unchanged: ResourceRef[];
  retirements: ResourceRef[];
  conflicts: (ResourceRef & { reason: string })[];
  requiredApprovals: (ResourceRef & { reason: string })[];
  missingBlobs: string[];
}
export type Metadata = {
  kind: ConfigKind;
  name: string | null;
  description: string | null;
  metadata: Record<string, unknown>;
};
export type StoredObject = typeof objects.$inferSelect;
export type Descriptor = Pick<
  Resource,
  "externalId" | "kind" | "name" | "contentHash" | "digest" | "description" | "requirements"
> & { spec: SourceResource };
export const identity = (r: Pick<Resource, "kind" | "externalId">) => resourceKey({ kind: r.kind, id: r.externalId });
export const currentCatalog = (db: Executor, s: Source) =>
  db
    .select()
    .from(resources)
    .where(and(eq(resources.orgId, s.orgId), eq(resources.sourceId, s.id)))
    .orderBy(asc(resources.kind), asc(resources.externalId));
export const live = (all: Resource[]) => all.filter((r) => !r.retiredAt);
export const digests = (entries: SourceResource[]) =>
  Array.from(new Set(entries.flatMap((e) => (e.kind === "mcp-server" ? [] : [e.digest]))));
export function descriptor(spec: SourceResource, objectsByHash: Map<string, StoredObject>): Descriptor {
  const base = { kind: spec.kind, externalId: spec.id, spec, contentHash: semanticHash(spec) };
  if (spec.kind === "mcp-server")
    return { ...base, name: spec.name ?? spec.id, description: null, digest: null, requirements: {} };
  const obj = objectsByHash.get(spec.digest);
  const meta = obj?.metadata as Metadata | undefined;
  configCheck(!meta || meta.kind === spec.kind, "A package cannot be reinterpreted as a different resource type.");
  return {
    ...base,
    name: spec.name ?? meta?.name ?? spec.id,
    description: meta?.description ?? null,
    digest: spec.digest,
    requirements: requirementsFor(spec, meta?.metadata ?? {}),
  };
}
export async function knownObjects(db: Executor, s: Source, hashes: string[]) {
  const rows = !hashes.length
    ? []
    : await db
        .select()
        .from(objects)
        .where(
          and(
            eq(objects.orgId, s.orgId),
            eq(objects.sourceId, s.id),
            inArray(objects.digest, hashes),
            or(isNull(objects.expiresAt), gt(objects.expiresAt, new Date())),
          ),
        );
  if (rows.reduce((n, r) => n + r.bytes, 0) > configLimits.total)
    throw new ConfigError("too_large", "The bundle set exceeds 32 MiB.", 413);
  return new Map(rows.map((obj) => [obj.digest, obj]));
}
export async function checkNames(db: Executor, s: Source, candidates: Descriptor[], keep: Resource[]) {
  const occupied = new Set(keep.map((r) => r.kind + ":" + r.name.toLowerCase()));
  const conflicts: Diff["conflicts"] = [];
  const names = candidates.map((r) => r.name.toLowerCase());
  if (!names.length) return conflicts;
  const { skills } = schema;
  const manual = await db
    .select({ name: skills.slug })
    .from(skills)
    .where(
      and(
        eq(skills.orgId, s.orgId),
        s.ownerUserId ? eq(skills.ownerUserId, s.ownerUserId) : isNull(skills.ownerUserId),
        isNull(skills.deletedAt),
        inArray(skills.slug, names),
      ),
    );
  for (const skill of manual) occupied.add("skill:" + skill.name.toLowerCase());
  const other = await db
    .select({ source: resources.sourceId, kind: resources.kind, name: resources.name })
    .from(resources)
    .innerJoin(sources, eq(resources.sourceId, sources.id))
    .where(
      and(
        eq(resources.orgId, s.orgId),
        isNull(resources.retiredAt),
        isNull(sources.disconnectedAt),
        s.ownerUserId ? eq(sources.ownerUserId, s.ownerUserId) : isNull(sources.ownerUserId),
      ),
    );
  for (const row of other) if (row.source !== s.id) occupied.add(row.kind + ":" + row.name.toLowerCase());
  for (const proposed of candidates) {
    const name = proposed.kind + ":" + proposed.name.toLowerCase();
    if (occupied.has(name)) conflicts.push({ ...refOf(proposed.spec), reason: "name_in_use" });
    if (
      proposed.kind === "skill" &&
      proposed.spec.name &&
      (proposed.name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(proposed.name))
    )
      conflicts.push({ ...refOf(proposed.spec), reason: "invalid_skill_name" });
    occupied.add(name);
  }
  return conflicts;
}

/** A limited publisher's snapshot is authoritative only for the kinds on its credential. */
export async function compareManifest(db: Executor, s: Source, m: ConfigManifest, all: Resource[], full = false) {
  const result: Diff = {
    creates: [],
    updates: [],
    unchanged: [],
    retirements: [],
    conflicts: [],
    requiredApprovals: [],
    missingBlobs: [],
  };
  const before = new Map(live(all).map((row) => [identity(row), row]));
  const after = new Set(m.resources.map(resourceKey));
  const remove = new Set(m.removals?.map(resourceKey));
  const hashes = digests(m.resources);
  const known = await knownObjects(db, s, hashes);
  result.missingBlobs = hashes.filter((d) => !known.has(d));
  const candidates: Descriptor[] = [];
  const remaining: Resource[] = [];
  // Recomputed during apply under the source lock, even if inheritance changed after planning.
  const inherited = new Set(
    (
      await db
        .select({ p: bindings.preferences })
        .from(bindings)
        .where(and(eq(bindings.sourceId, s.id), eq(bindings.orgId, s.orgId)))
    ).flatMap(({ p }) => (p as { inherit?: string[] }).inherit ?? []),
  );
  for (const spec of m.resources) {
    const previous = before.get(resourceKey(spec));
    const next = descriptor(spec, known);
    candidates.push(next);
    const changed = !previous || previous.contentHash !== next.contentHash;
    (previous ? (changed ? result.updates : result.unchanged) : result.creates).push(refOf(spec));
    if (changed && (previous || spec.kind === "mcp-server" || inherited.has(spec.kind)))
      result.requiredApprovals.push({
        ...refOf(spec),
        reason: spec.kind === "mcp-server" ? "connection" : previous ? "changed_content" : "inherited_content",
      });
  }
  for (const [key, old] of before) {
    if (after.has(key)) continue;
    if (remove.has(key) || (m.mode === "snapshot" && (full || s.tokenScopes.includes(scopeFor(old.kind))))) {
      result.retirements.push({ kind: old.kind, id: old.externalId });
    } else remaining.push(old);
  }
  if (result.retirements.length) {
    for (const ref of result.retirements)
      result.requiredApprovals.push({ ...ref, reason: m.resources.length ? "retirement" : "empty_selection" });
  }
  configCheck(
    remaining.length + candidates.length <= configLimits.resources,
    "Too many live resources in this source.",
  );
  result.conflicts = await checkNames(db, s, candidates, remaining);
  // The owner's copy of a plan is always regenerated after uploads. An embedded skill name can
  // introduce a conflict after its digest was initially presented without the files.
  return { diff: result, candidates, remaining, known };
}
export const planView = (p: Plan, diff: Diff) => ({
  planId: p.id,
  baseRevision: p.baseRevision,
  manifestDigest: p.manifestDigest,
  ...diff,
  expiresAt: p.expiresAt.toISOString(),
});
export const planQuery = (db: Executor, s: Source, id: string) =>
  db
    .select()
    .from(plans)
    .where(and(eq(plans.sourceId, s.id), eq(plans.orgId, s.orgId), eq(plans.id, id)));
export async function readConfigurationPlan(db: Executor, s: Source, id: string, replay = false) {
  if (!z.uuid().safeParse(id).success) throw unavailable();
  const [p] = await planQuery(db, s, id);
  if (!p || p.tokenVersion !== s.tokenVersion) throw unavailable();
  if (p.expiresAt.getTime() <= Date.now())
    throw new ConfigError("expired", "This plan expired. Create a new plan.", 410);
  if (!replay && (p.baseRevision !== s.revision || p.appliedRevision !== null)) throw stale();
  return p;
}
export const applyInput = z.strictObject({
  planId: z.uuid(),
  baseRevision: z.number().int().nonnegative(),
  manifestDigest: configDigest,
});
export function requireComplete(diff: Diff) {
  if (diff.conflicts.length) throw collision("Choose a different name and replan.");
  if (diff.missingBlobs.length) throw new ConfigError("incomplete", "Upload the missing files before continuing.", 409);
}
export async function planConfiguration(deps: ConfigDeps, id: string, auth: Publisher, body: unknown) {
  configEnabled(deps);
  return deps.db.transaction(async (tx) => {
    const s = await publishedSource(tx, id, auth, ["plan"], true);
    const m = parseManifest(body);
    const touched = [...m.resources, ...(m.removals ?? [])];
    checkScopes(
      s,
      touched.map((r) => scopeFor(r.kind)),
    );
    if (m.baseRevision !== s.revision) throw stale();
    const { diff } = await compareManifest(tx, s, m, await currentCatalog(tx, s));
    const pending = await tx
      .select({ id: plans.id })
      .from(plans)
      .where(and(eq(plans.sourceId, id), isNull(plans.appliedRevision), gt(plans.expiresAt, new Date())))
      .limit(50);
    if (pending.length >= 50)
      throw new ConfigError("too_many_plans", "Too many pending plans. Try again when earlier plans expire.", 429);
    const expiresAt = new Date(Date.now() + configLimits.ttl);
    const [p] = await tx
      .insert(plans)
      .values({
        orgId: s.orgId,
        sourceId: s.id,
        tokenVersion: s.tokenVersion,
        baseRevision: s.revision,
        manifest: m,
        manifestDigest: semanticHash(m),
        preview: diff,
        expiresAt,
      })
      .returning();
    if (!p) throw unavailable();
    // Already staged identical bytes stay available for this plan's entire lifetime.
    const staged = digests(m.resources);
    if (staged.length)
      await tx
        .update(objects)
        .set({ expiresAt })
        .where(and(eq(objects.sourceId, id), inArray(objects.digest, staged), gt(objects.expiresAt, new Date())));
    deps.observe?.({
      conflicts: diff.conflicts.length,
      changes: diff.creates.length + diff.updates.length + diff.retirements.length,
    });
    return planView(p, diff);
  });
}
