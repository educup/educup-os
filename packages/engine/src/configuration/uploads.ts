import { randomUUID } from "node:crypto";
import { and, type Executor, eq, inArray, isNotNull, isNull, lt, notInArray, or } from "@agenteschat/db";
import { z } from "zod";
import { assertStorageRoom } from "../limits";
import {
  type ConfigDeps,
  checkScopes,
  collision,
  configEnabled,
  objects,
  type Publisher,
  plans,
  publishedSource,
  resources,
  revisions,
  type Source,
  sources,
  unavailable,
  validate,
} from "./access";
import {
  ConfigError,
  type ConfigManifest,
  type ConfigPackage,
  configCheck,
  configDigest,
  configLimits,
  decodeBase64,
  hashBytes,
  packageContents,
  readPackage,
  requirementsFor,
  type SourceResource,
  scopeFor,
} from "./contract";
import { digests, type Metadata, readConfigurationPlan, type StoredObject } from "./plan";

export const uploadInput = z.strictObject({
  planId: z.uuid(),
  digest: configDigest,
  content: z
    .string()
    .min(1)
    .max(4 * Math.ceil(configLimits.blob / 3)),
});
export async function readObject(deps: ConfigDeps, s: Source, obj: StoredObject) {
  if (obj.orgId !== s.orgId || obj.sourceId !== s.id) throw unavailable();
  const store = await deps.blobs.forConfig(s.orgId, obj.storageConfigId);
  const blob = await store.get(obj.blobKey);
  if (!blob || blob.body.byteLength !== obj.bytes || hashBytes(blob.body) !== obj.digest)
    throw new ConfigError("missing_object", "The staged content changed. Replan and restage the package.", 409);
  return blob.body;
}
export function bundleMetadata(bundle: ConfigPackage, refs: SourceResource[]): Metadata {
  const first = refs[0];
  if (!first || first.kind === "mcp-server" || !refs.every((r) => r.kind === first.kind))
    throw collision("Only matching files from this plan can be uploaded.");
  const content = packageContents(bundle, first.kind);
  const raw = (content.metadata as Record<string, unknown>).metadata;
  // Retain only the documented execution metadata. Free text and supporting files stay in the store.
  const extensions =
    raw && typeof raw === "object"
      ? Object.fromEntries(
          Object.entries(raw).filter(([k]) =>
            ["execution", "platforms", "requires-cli", "requires-mcp", "requires-tools"].includes(k),
          ),
        )
      : {};
  const metadata = { metadata: extensions };
  for (const entry of refs) if (entry.kind !== "mcp-server") requirementsFor(entry, metadata);
  return { kind: first.kind, name: content.name, description: content.description, metadata };
}
export async function stageConfiguration(deps: ConfigDeps, id: string, auth: Publisher, body: unknown) {
  configEnabled(deps);
  const source = await publishedSource(deps.db, id, auth, ["sync"]);
  const input = validate(uploadInput, body);
  const plan = await readConfigurationPlan(deps.db, source, input.planId);
  const m = plan.manifest as ConfigManifest;
  const refs = m.resources.filter((r) => r.kind !== "mcp-server" && r.digest === input.digest);
  checkScopes(
    source,
    refs.map((r) => scopeFor(r.kind)),
  );
  if (!refs.length) throw collision("The file is not in this plan.");
  const bytes = decodeBase64(input.content);
  if (hashBytes(bytes) !== input.digest)
    throw new ConfigError("digest_mismatch", "Upload the exact bytes the plan covers.");
  configCheck(!bytes.includes(Buffer.from(auth.token)), "Remove credentials before publishing.");
  const meta = bundleMetadata(readPackage(bytes), refs);
  const location = await deps.blobs.forOrg(source.orgId);
  const blobKey = location.prefix + "configuration/" + id + "/" + randomUUID();
  let uploaded = false;
  let committed = false;
  try {
    // Check for an identical staged object before the remote write. A concurrent upload can still win.
    const key = and(eq(objects.sourceId, id), eq(objects.digest, input.digest));
    const [present] = await deps.db.select().from(objects).where(key);
    if (!present) {
      if (location.storageConfigId === null) await assertStorageRoom(deps.db, source.orgId, bytes.length);
      await location.store.put(blobKey, bytes, { contentType: "application/json" });
      uploaded = true;
    }
    committed = await deps.db.transaction(async (tx) => {
      const s = await publishedSource(tx, id, auth, ["sync", ...refs.map((r) => scopeFor(r.kind))], true);
      const current = await readConfigurationPlan(tx, s, input.planId);
      const [other] = await tx.select().from(objects).where(key);
      if (other) {
        if ((other.metadata as Metadata).kind !== meta.kind) throw collision("Incompatible package.");
        if (other.expiresAt && other.expiresAt < current.expiresAt)
          await tx.update(objects).set({ expiresAt: current.expiresAt }).where(key);
        return false;
      }
      if (!uploaded) throw collision("The staging area changed. Retry this upload.");
      const staged = await tx
        .select({ bytes: objects.bytes })
        .from(objects)
        .where(
          and(
            eq(objects.sourceId, id),
            or(isNotNull(objects.expiresAt), inArray(objects.digest, digests(m.resources))),
          ),
        );
      if (staged.reduce((n, r) => n + r.bytes, bytes.length) > configLimits.total)
        throw new ConfigError("too_large", "The pending upload limit is 32 MiB.", 413);
      if (location.storageConfigId === null) await assertStorageRoom(tx, s.orgId, bytes.length);
      await tx.insert(objects).values({
        orgId: s.orgId,
        sourceId: id,
        digest: input.digest,
        metadata: meta,
        bytes: bytes.length,
        storageConfigId: location.storageConfigId,
        blobKey,
        expiresAt: current.expiresAt,
      });
      return true;
    });
    deps.observe?.({ stagedBytes: committed ? bytes.length : 0 });
    return { digest: input.digest, stored: true };
  } finally {
    if (uploaded && !committed) await location.store.delete(blobKey).catch(() => undefined);
  }
}
/** Once a source commits, only its current and retained revisions keep objects alive. A still-open
 * plan referencing another version leases it until expiry. Clean up through the regular worker. */
export async function markUnreferenced(db: Executor, s: Source) {
  const kept = new Set<string>();
  const current = await db
    .select({ digest: resources.digest })
    .from(resources)
    .where(and(eq(resources.sourceId, s.id), isNull(resources.retiredAt)));
  for (const row of current) if (row.digest) kept.add(row.digest);
  const history = await db
    .select({ resources: revisions.resources })
    .from(revisions)
    .where(eq(revisions.sourceId, s.id));
  for (const row of history) for (const hash of digests(row.resources as SourceResource[])) kept.add(hash);
  await db
    .update(objects)
    .set({ expiresAt: new Date(Date.now() + configLimits.ttl) })
    .where(
      and(
        eq(objects.sourceId, s.id),
        isNull(objects.expiresAt),
        kept.size ? notInArray(objects.digest, [...kept]) : undefined,
      ),
    );
}
export async function cleanConfigurationStaging(deps: ConfigDeps, now = new Date()) {
  const expired = await deps.db.delete(plans).where(lt(plans.expiresAt, now)).returning({ id: plans.id });
  const orphaned = await deps.db.select().from(objects).where(lt(objects.expiresAt, now)).limit(50);
  let removed = 0;
  for (const row of orphaned) {
    try {
      const store = await deps.blobs.forConfig(row.orgId, row.storageConfigId);
      const deleted = await deps.db.transaction(async (tx) => {
        await tx.select({ id: sources.id }).from(sources).where(eq(sources.id, row.sourceId)).for("update");
        const gone = await tx
          .delete(objects)
          .where(
            and(
              eq(objects.sourceId, row.sourceId),
              eq(objects.digest, row.digest),
              eq(objects.blobKey, row.blobKey),
              lt(objects.expiresAt, now),
            ),
          )
          .returning({ id: objects.sourceId });
        // Roll back the database deletion on storage errors so the next sweep can retry it.
        if (gone.length) await store.delete(row.blobKey);
        return gone.length > 0;
      });
      if (deleted) removed++;
    } catch {
      /* A disabled storage provider should not block other sources. */
    }
  }
  return { plans: expired.length, objects: removed };
}
