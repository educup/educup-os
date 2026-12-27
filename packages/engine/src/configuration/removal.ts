import { and, type Executor, eq, inArray, isNull } from "@agenteschat/db";
import { z } from "zod";
import { enqueue } from "../outbox";
import { createBlobStoreResolver, type StorageDeps } from "../storage";
import { objects, plans, sources } from "./access";

const keys = z
  .array(
    z.object({
      storageConfigId: z.uuid().nullable(),
      blobKey: z.string().regex(/(?:^|\/)configuration\/(?:copies|[0-9a-f-]{36})\/[0-9a-f-]{36}$/),
    }),
  )
  .max(50);
/** Delete a departing member's personal libraries. Queue exact opaque object keys in the same
 * transaction, so losing the catalog cannot leave live content in either backing store. */
export async function dropMemberConfiguration(tx: Executor, orgId: string, userId: string) {
  const owned = await tx
    .select({ id: sources.id })
    .from(sources)
    .where(and(eq(sources.orgId, orgId), eq(sources.ownerUserId, userId)))
    .orderBy(sources.id)
    .for("update");
  if (owned.length) {
    const ids = owned.map((row) => row.id);
    const files = await tx
      .select({ storageConfigId: objects.storageConfigId, blobKey: objects.blobKey })
      .from(objects)
      .where(and(eq(objects.orgId, orgId), inArray(objects.sourceId, ids)));
    for (let offset = 0; offset < files.length; offset += 50) {
      await enqueue(tx, {
        orgId,
        kind: "user.files.purge",
        payload: { configurationFiles: files.slice(offset, offset + 50) },
        maxAttempts: 8,
      });
    }
    await tx
      .delete(sources)
      .where(and(eq(sources.orgId, orgId), eq(sources.ownerUserId, userId), inArray(sources.id, ids)));
  }
  // Rejoining must never resurrect a publisher or pending approval issued by this manager.
  const issued = await tx
    .update(sources)
    .set({ tokenIssuerId: null, tokenHash: null, tokenScopes: [], tokenExpiresAt: null })
    .where(and(eq(sources.orgId, orgId), eq(sources.tokenIssuerId, userId)))
    .returning({ id: sources.id });
  if (issued.length)
    await tx.delete(plans).where(
      and(
        eq(plans.orgId, orgId),
        inArray(
          plans.sourceId,
          issued.map((r) => r.id),
        ),
        isNull(plans.appliedRevision),
      ),
    );
  await tx
    .update(plans)
    .set({ approvedAt: null, approvedBy: null })
    .where(and(eq(plans.orgId, orgId), eq(plans.approvedBy, userId), isNull(plans.appliedRevision)));
}
export async function purgeConfigurationFiles(deps: StorageDeps, orgId: string, files: unknown) {
  const stores = createBlobStoreResolver(deps);
  for (const file of keys.parse(files)) {
    if (!file.storageConfigId && !file.blobKey.startsWith("orgs/" + orgId + "/configuration/"))
      throw new Error("Unexpected configuration location");
    const store = await stores.forConfig(orgId, file.storageConfigId);
    await store.delete(file.blobKey);
  }
}
