import type { Database } from "@agenteschat/db";
import { z } from "zod";
import { ConflictError, ForbiddenError } from "../errors";
import { type Caller, need, scopeOf, sha } from "./access";
import { effectiveOperations } from "./business";
import { edgeArguments, edgeReceipt, functionsList } from "./expressions";
import type { Providers } from "./providers";
import { managedBackend } from "./queue";
import { bridgeRequest, running, runOperation } from "./runtime";
import { fingerprint } from "./source";
import { fileOperation } from "./storage";

export const resourceRequest = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("function"), name: z.string().max(48), args: edgeArguments }).strict(),
  z.object({ kind: z.literal("file"), file: fileOperation }).strict(),
  z
    .object({ kind: z.literal("watch"), read: bridgeRequest.omit({ requestKey: true }), cursor: sha.optional() })
    .strict(),
]);
export async function resourceAction(
  db: Database,
  actor: Caller,
  appId: string,
  request: z.infer<typeof resourceRequest>,
  providers: Providers,
) {
  const input = resourceRequest.parse(request);
  const { a, identity, permissions, release, version } = await running(db, actor, appId);
  if (input.kind === "function") {
    const names = functionsList.safeParse(version.manifest.functions);
    if (!names.success || !names.data.includes(input.name) || a.app.backend !== "managed" || !identity)
      throw new ForbiddenError();
    if (!providers.database?.invoke) throw new ConflictError("Function is unavailable", "app_provider_unconfigured");
    const s = scopeOf(a.app);
    const target = {
      projectId: await managedBackend(db, s),
      name: input.name,
      args: input.args,
      subject: identity.subject,
      releaseId: release.id,
      receipt: edgeReceipt.parse(release.receipt.functions),
    };
    const response = await providers.database.invoke(s, target);
    if ((await running(db, actor, appId)).release.id !== release.id) throw new ForbiddenError();
    return response;
  }
  if (input.kind === "watch") {
    if (!permissions.includes("data") || !permissions.includes("realtime")) throw new ForbiddenError();
    const current = effectiveOperations(a, version.manifest).find((t) => t.id === input.read.operation);
    if (!current || !["list", "get"].includes(current.handler)) throw new ForbiddenError();
    // Do not hand a durable Realtime channel or a database token to app code. Poll through
    // the same row policies as a normal read and reauthorize after each remote request.
    const value = await runOperation(db, actor, appId, input.read, providers.database);
    const after = await running(db, actor, appId);
    if (
      after.release.id !== release.id ||
      !after.a.rights.has(current.permission) ||
      fingerprint(after.a.m.roleIds) !== fingerprint(a.m.roleIds)
    )
      throw new ForbiddenError();
    const cursor = fingerprint([release.id, input.read, value]);
    return {
      cursor,
      refreshAfterMs: 3000,
      changed: input.cursor !== cursor,
      ...(input.cursor !== cursor ? { value } : {}),
    };
  }
  if (!identity || !permissions.includes("storage") || a.app.backend !== "managed") throw new ForbiddenError();
  if (input.file.action !== "get") need(a, "records");
  if (!providers.database?.file) throw new ConflictError("Storage is unavailable", "app_provider_unconfigured");
  const scope = scopeOf(a.app);
  const target = { projectId: await managedBackend(db, scope), subject: identity.subject, releaseId: release.id };
  const response = await providers.database.file(scope, target, input.file);
  const after = await running(db, actor, appId);
  if (after.release.id !== release.id || after.identity?.subject !== identity.subject) throw new ForbiddenError();
  return response;
}
