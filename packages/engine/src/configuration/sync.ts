import { and, eq, inArray, isNull, lte, schema, type Transaction } from "@agenteschat/db";
import { z } from "zod";
import { sha256 } from "../crypto";
import { assertStorageRoom } from "../limits";
import {
  auditSource,
  bindings,
  type ConfigDeps,
  checkScopes,
  collision,
  configEnabled,
  createSourceRow,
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
  sourceName,
  sources,
  stale,
  unavailable,
  validate,
} from "./access";
import {
  ConfigError,
  type ConfigManifest,
  configLimits,
  hashBytes,
  parseManifest,
  readPackage,
  resourceKey,
  type SourceResource,
  scopeFor,
  semanticHash,
} from "./contract";
import {
  applyInput,
  compareManifest,
  currentCatalog,
  type Diff,
  digests,
  identity,
  live,
  planView,
  readConfigurationPlan,
  requireComplete,
} from "./plan";
import { bundleMetadata, markUnreferenced, readObject } from "./uploads";

export const reviewInput = z.strictObject({ planId: z.uuid(), manifestDigest: applyInput.shape.manifestDigest });
const base = z.number().int().nonnegative();
export const rollbackInput = z.strictObject({
  baseRevision: base,
  revision: base.positive(),
  confirm: z.literal(true),
});
export const disconnectInput = z.strictObject({ baseRevision: base, confirm: z.literal(true) });
export const copyInput = z.strictObject({ resourceId: z.uuid(), name: sourceName, baseRevision: base });
export const historyLimit = 20;
export const countChanges = (diff: Diff) => ({
  creates: diff.creates.length,
  updates: diff.updates.length,
  retirements: diff.retirements.length,
  unchanged: diff.unchanged.length,
});
function publisherChecks(s: Source, m: ConfigManifest) {
  checkScopes(
    s,
    [...m.resources, ...(m.removals ?? [])].map((r) => scopeFor(r.kind)),
  );
}
async function lockCatalog(tx: Transaction, s: Source) {
  // Serialize collision checks across sources with the same namespace, including detached copies.
  await tx
    .select({ id: schema.organizations.id })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, s.orgId))
    .for("update");
}
export async function checkPackageSet(deps: ConfigDeps, s: Source, m: ConfigManifest) {
  // Storage resolution can use a second DB query. Keep that and all network I/O outside row locks.
  const hashes = digests(m.resources);
  if (!hashes.length) return;
  const staged = await deps.db
    .select()
    .from(objects)
    .where(and(eq(objects.sourceId, s.id), eq(objects.orgId, s.orgId), inArray(objects.digest, hashes)));
  if (staged.length !== hashes.length)
    throw new ConfigError("incomplete", "Upload all missing files before applying.", 409);
  for (const obj of staged) readPackage(await readObject(deps, s, obj));
}
export async function reviewConfiguration(deps: ConfigDeps, who: Principal, id: string, raw: unknown) {
  configEnabled(deps);
  const request = validate(reviewInput, raw);
  return deps.db.transaction(async (tx) => {
    const s = await managedConfigurationSource(tx, who, id, true);
    const p = await readConfigurationPlan(tx, s, request.planId);
    if (!s.enabled || p.manifestDigest !== request.manifestDigest) throw stale();
    const m = parseManifest(p.manifest);
    const { diff } = await compareManifest(tx, s, m, await currentCatalog(tx, s));
    requireComplete(diff);
    await tx
      .update(plans)
      .set({ approvedBy: who.userId, approvedAt: new Date(), preview: diff })
      .where(eq(plans.id, p.id));
    await auditSource(tx, s, who, "reviewed", { plan: p.id, ...countChanges(diff) });
    return { ...planView(p, diff), approved: true };
  });
}
/** Called only with the source row locked. Preserve deliberate overrides. Reauthorizing a connector
 * is separate from content approval, even after a rollback to a previously known endpoint. */
async function commitCatalog(
  tx: Transaction,
  s: Source,
  m: ConfigManifest,
  all: Resource[],
  comparison: Awaited<ReturnType<typeof compareManifest>>,
  who: Principal | null,
  action: "applied" | "rolled_back" | "copied",
) {
  const { diff, candidates, remaining } = comparison;
  requireComplete(diff);
  const now = new Date();
  const totals = countChanges(diff);
  if (!totals.creates && !totals.updates && !totals.retirements && action === "applied") {
    await tx.update(sources).set({ lastSyncAt: now }).where(eq(sources.id, s.id));
    return { revision: s.revision, status: "unchanged" };
  }
  const byKey = new Map(all.map((r) => [identity(r), r]));
  const removed = new Set(diff.retirements.map(resourceKey));
  const retiring = all.filter((r) => removed.has(identity(r))).map((r) => r.id);
  if (retiring.length)
    await tx
      .update(resources)
      .set({ retiredAt: now, updatedAt: now })
      .where(and(eq(resources.sourceId, s.id), inArray(resources.id, retiring)));
  const insert = [];
  const reset = new Set(retiring);
  for (const item of candidates) {
    const old = byKey.get(identity(item));
    if (!old) insert.push({ ...item, sourceId: s.id, orgId: s.orgId, version: 1 });
    else if (old.retiredAt || old.contentHash !== item.contentHash) {
      if (old.kind === "mcp-server" || old.retiredAt) reset.add(old.id);
      await tx
        .update(resources)
        .set({ ...item, version: old.version + 1, retiredAt: null, updatedAt: now })
        .where(eq(resources.id, old.id));
    }
  }
  if (insert.length) await tx.insert(resources).values(insert);
  if (reset.size) {
    const rows = await tx.select().from(bindings).where(eq(bindings.sourceId, s.id));
    for (const row of rows) {
      const pref = row.preferences as { overrides?: Record<string, unknown> };
      const overrides = { ...pref.overrides };
      for (const key of reset) overrides[key] = { mode: "disabled" };
      await tx
        .update(bindings)
        .set({ preferences: { ...pref, overrides }, updatedAt: now })
        .where(and(eq(bindings.sourceId, s.id), eq(bindings.agentId, row.agentId), eq(bindings.userId, row.userId)));
    }
  }
  const catalog = [...remaining.map((r) => r.spec as SourceResource), ...m.resources];
  const active = digests(catalog);
  if (active.length)
    await tx
      .update(objects)
      .set({ expiresAt: null })
      .where(and(eq(objects.sourceId, s.id), inArray(objects.digest, active)));
  const revision = s.revision + 1;
  await tx.insert(revisions).values({
    orgId: s.orgId,
    sourceId: s.id,
    revision,
    label: m.revision,
    digest: semanticHash(m),
    resources: catalog,
    summary: totals,
    actorId: who?.userId ?? null,
  });
  await tx.delete(revisions).where(and(eq(revisions.sourceId, s.id), lte(revisions.revision, revision - historyLimit)));
  await markUnreferenced(tx, s);
  await tx.update(sources).set({ revision, updatedAt: now, lastSyncAt: now }).where(eq(sources.id, s.id));
  await auditSource(tx, s, who, action, { revision, ...totals });
  return { revision, status: action };
}

export async function applyConfiguration(
  deps: ConfigDeps,
  id: string,
  auth: Publisher,
  raw: unknown,
  key: string | undefined,
) {
  configEnabled(deps);
  const s = await publishedSource(deps.db, id, auth, ["sync"]);
  const request = validate(applyInput, raw);
  const retry = sha256(
    validate(
      z
        .string()
        .min(1)
        .max(200)
        .regex(/^[A-Za-z0-9._:-]+$/),
      key,
    ),
  );
  const previous = await readConfigurationPlan(deps.db, s, request.planId, true);
  if (request.manifestDigest !== previous.manifestDigest || request.baseRevision !== previous.baseRevision)
    throw stale();
  if (previous.appliedRevision === null) {
    if (request.baseRevision !== s.revision) throw stale();
    const m = parseManifest(previous.manifest);
    publisherChecks(s, m);
    await checkPackageSet(deps, s, m);
  }
  return deps.db.transaction(async (tx) => {
    const current = await publishedSource(tx, id, auth, ["sync"], true);
    const p = await readConfigurationPlan(tx, current, request.planId, true);
    if (p.appliedRevision !== null) {
      if (p.idempotencyHash !== retry) throw stale();
      return { revision: p.appliedRevision, status: p.appliedRevision === p.baseRevision ? "unchanged" : "applied" };
    }
    if (p.baseRevision !== current.revision) throw stale();
    const [already] = await tx
      .select({ id: plans.id })
      .from(plans)
      .where(and(eq(plans.sourceId, id), eq(plans.idempotencyHash, retry)));
    if (already) throw collision("Use a different idempotency key for a different plan.");
    const m = parseManifest(p.manifest);
    publisherChecks(current, m);
    await lockCatalog(tx, current);
    const all = await currentCatalog(tx, current);
    const comparison = await compareManifest(tx, current, m, all);
    requireComplete(comparison.diff);
    if (comparison.diff.requiredApprovals.length) {
      if (!p.approvedBy || !p.approvedAt)
        throw new ConfigError("approval_required", "Review the plan in Configuration sources.", 409);
      await managedConfigurationSource(tx, { orgId: current.orgId, userId: p.approvedBy }, id);
    }
    const result = await commitCatalog(tx, current, m, all, comparison, null, "applied");
    await tx
      .update(plans)
      .set({ idempotencyHash: retry, appliedRevision: result.revision, preview: comparison.diff })
      .where(eq(plans.id, p.id));
    return result;
  });
}
export async function getConfigurationRevision(deps: ConfigDeps, s: Source, revision: number) {
  const [row] = await deps.db
    .select()
    .from(revisions)
    .where(and(eq(revisions.orgId, s.orgId), eq(revisions.sourceId, s.id), eq(revisions.revision, revision)));
  if (!row) throw unavailable();
  return row;
}
export async function rollbackConfiguration(deps: ConfigDeps, who: Principal, id: string, raw: unknown) {
  configEnabled(deps);
  const { baseRevision, revision } = validate(rollbackInput, raw);
  const source = await managedConfigurationSource(deps.db, who, id);
  if (source.revision !== baseRevision) throw stale();
  const old = await getConfigurationRevision(deps, source, revision);
  const m = parseManifest({
    schemaVersion: "1.0",
    revision: "rollback-" + revision,
    baseRevision,
    mode: "snapshot",
    resources: old.resources,
  });
  await checkPackageSet(deps, source, m);
  return deps.db.transaction(async (tx) => {
    const s = await managedConfigurationSource(tx, who, id, true);
    if (s.revision !== baseRevision) throw stale();
    await lockCatalog(tx, s);
    const all = await currentCatalog(tx, s);
    return commitCatalog(tx, s, m, all, await compareManifest(tx, s, m, all, true), who, "rolled_back");
  });
}
export async function disconnectPreview(deps: ConfigDeps, who: Principal, id: string) {
  const s = await managedConfigurationSource(deps.db, who, id);
  const rows = await deps.db.select({ agentId: bindings.agentId }).from(bindings).where(eq(bindings.sourceId, id));
  return {
    revision: s.revision,
    resources: live(await currentCatalog(deps.db, s)).length,
    agents: [...new Set(rows.map((r) => r.agentId))],
  };
}
export async function disconnectConfiguration(deps: ConfigDeps, who: Principal, id: string, raw: unknown) {
  const { baseRevision } = validate(disconnectInput, raw);
  return deps.db.transaction(async (tx) => {
    const s = await managedConfigurationSource(tx, who, id, true);
    if (s.revision !== baseRevision) throw stale();
    const now = new Date();
    await tx.delete(bindings).where(eq(bindings.sourceId, id));
    await tx.delete(plans).where(eq(plans.sourceId, id));
    await tx
      .update(resources)
      .set({ retiredAt: now, updatedAt: now })
      .where(and(eq(resources.sourceId, id), isNull(resources.retiredAt)));
    await tx
      .update(sources)
      .set({
        enabled: false,
        tokenHash: null,
        tokenIssuerId: null,
        tokenScopes: [],
        tokenExpiresAt: null,
        tokenVersion: s.tokenVersion + 1,
        disconnectedAt: now,
        updatedAt: now,
      })
      .where(eq(sources.id, id));
    // Keep audit and revision summaries, release the content after the recovery window.
    await tx
      .update(objects)
      .set({ expiresAt: new Date(now.getTime() + 30 * 86400_000) })
      .where(and(eq(objects.sourceId, id), isNull(objects.expiresAt)));
    await auditSource(tx, s, who, "disconnected", { revision: s.revision });
    return { disconnected: true };
  });
}

/** A detached copy gets its own source, identity and physical object. It never inherits credentials,
 * sharing rules, approvals or bindings. Only the authenticated owner can update it. */
export async function copyConfiguration(deps: ConfigDeps, who: Principal, id: string, raw: unknown) {
  configEnabled(deps);
  const { baseRevision, resourceId, name } = validate(copyInput, raw);
  const s = await managedConfigurationSource(deps.db, who, id);
  if (s.revision !== baseRevision) throw stale();
  const [original] = await deps.db
    .select()
    .from(resources)
    .where(and(eq(resources.sourceId, id), eq(resources.id, resourceId), isNull(resources.retiredAt)));
  if (!original) throw unavailable();
  const m = parseManifest({
    baseRevision: 0,
    revision: "copy",
    schemaVersion: "1.0",
    mode: "snapshot",
    resources: [{ ...(original.spec as SourceResource), name }],
  });
  const location = await deps.blobs.forOrg(s.orgId);
  const key = location.prefix + "configuration/copies/" + crypto.randomUUID();
  const [object] = original.digest
    ? await deps.db
        .select()
        .from(objects)
        .where(and(eq(objects.sourceId, id), eq(objects.digest, original.digest)))
    : [];
  if (original.digest && !object) throw unavailable();
  if (object) {
    const bytes = await readObject(deps, s, object);
    if (location.storageConfigId === null) await assertStorageRoom(deps.db, s.orgId, bytes.length);
    await location.store.put(key, bytes, { contentType: "application/json" });
  }
  try {
    return await deps.db.transaction(async (tx) => {
      const source = await managedConfigurationSource(tx, who, id, true);
      if (source.revision !== baseRevision) throw stale();
      await lockCatalog(tx, source);
      const copy = await createSourceRow(tx, who, name, s.scope, "copy");
      if (object) {
        if (location.storageConfigId === null) await assertStorageRoom(tx, s.orgId, object.bytes);
        await tx.insert(objects).values({
          sourceId: copy.id,
          orgId: s.orgId,
          bytes: object.bytes,
          digest: object.digest,
          metadata: object.metadata,
          storageConfigId: location.storageConfigId,
          blobKey: key,
        });
      }
      const result = await commitCatalog(tx, copy, m, [], await compareManifest(tx, copy, m, [], true), who, "copied");
      return { ...result, id: copy.id };
    });
  } catch (error) {
    if (object) await location.store.delete(key).catch(() => undefined);
    throw error;
  }
}

// Only the owner edits a detached copy. Preserve attachments and stable identities across revisions.
export const editCopy = z.strictObject({
  baseRevision: base,
  confirm: z.literal(true),
  content: z.string().min(1).max(configLimits.file),
});
export async function editConfigurationCopy(deps: ConfigDeps, who: Principal, id: string, raw: unknown) {
  configEnabled(deps);
  const { baseRevision, content } = validate(editCopy, raw);
  const s = await managedConfigurationSource(deps.db, who, id);
  if (s.kind !== "copy") throw unavailable();
  if (s.revision !== baseRevision) throw stale();
  const [row] = live(await currentCatalog(deps.db, s));
  if (!row) throw unavailable();
  const spec = row.spec as SourceResource;
  let next: unknown;
  let bytes: Buffer | undefined;
  if (spec.kind === "mcp-server") {
    try {
      next = JSON.parse(content);
    } catch {
      throw new ConfigError("invalid_manifest", "Use a single server definition.");
    }
  } else {
    const [object] = await deps.db
      .select()
      .from(objects)
      .where(and(eq(objects.sourceId, id), eq(objects.digest, spec.digest)));
    if (!object) throw unavailable();
    const bundle = readPackage(await readObject(deps, s, object));
    const main = spec.kind === "skill" ? "SKILL.md" : "INSTRUCTIONS.md";
    bytes = Buffer.from(
      JSON.stringify({ files: bundle.files.map((f) => (f.path === main ? { path: main, content } : f)) }),
    );
    next = { ...spec, digest: hashBytes(bytes) };
  }
  const manifest = parseManifest({
    schemaVersion: "1.0",
    baseRevision,
    mode: "snapshot",
    revision: "edit-" + (baseRevision + 1),
    resources: [next],
  });
  const definition = manifest.resources[0];
  if (!definition || definition.id !== spec.id || definition.kind !== spec.kind)
    throw collision("Keep the resource identity.");
  const metadata = bytes ? bundleMetadata(readPackage(bytes), [definition]) : undefined;
  const storage = bytes ? await deps.blobs.forOrg(s.orgId) : undefined;
  const key = storage?.prefix + "configuration/copies/" + crypto.randomUUID();
  if (bytes && storage) {
    if (storage.storageConfigId === null) await assertStorageRoom(deps.db, s.orgId, bytes.length);
    await storage.store.put(key, bytes, { contentType: "application/json" });
  }
  let keep = false;
  try {
    return await deps.db.transaction(async (tx) => {
      const source = await managedConfigurationSource(tx, who, id, true);
      if (source.revision !== baseRevision || source.kind !== "copy") throw stale();
      await lockCatalog(tx, source);
      if (bytes && metadata && storage && definition.kind !== "mcp-server") {
        if (storage.storageConfigId === null) await assertStorageRoom(tx, s.orgId, bytes.length);
        const saved = await tx
          .insert(objects)
          .values({
            orgId: s.orgId,
            sourceId: id,
            bytes: bytes.length,
            digest: definition.digest,
            metadata,
            blobKey: key,
            storageConfigId: storage.storageConfigId,
          })
          .onConflictDoNothing()
          .returning({ key: objects.blobKey });
        keep = saved.length > 0;
      }
      const all = await currentCatalog(tx, source);
      return commitCatalog(
        tx,
        source,
        manifest,
        all,
        await compareManifest(tx, source, manifest, all, true),
        who,
        "applied",
      );
    });
  } catch (error) {
    keep = false;
    throw error;
  } finally {
    if (storage && !keep) await storage.store.delete(key).catch(() => {});
  }
}
