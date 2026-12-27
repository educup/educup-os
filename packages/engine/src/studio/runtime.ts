import { and, type Database, type Executor, eq, gt, inArray, isNull, schema } from "@agenteschat/db";
import { z } from "zod";
import { randomToken, sha256 } from "../crypto";
import { ForbiddenError, NotFoundError } from "../errors";
import {
  access,
  apps,
  type Caller,
  checkRevision,
  credentials,
  domains,
  event,
  need,
  type Scope,
  scoped,
  scopeOf,
  sessionOnly,
  uuid,
} from "./access";
import { active } from "./activation";
import { effectiveOperations, invokeOperation } from "./business";
import { update } from "./drafts";
import { prepare } from "./manifest";
import { draftFor, filePath, snapshot } from "./source";

import { subjectId } from "./subject";

export { subjectId };
export type AssetBundle = { entry: string; files: Record<string, string>; digest: string };
export type SessionContext = { publicUrl: string; serviceOrigin?: string };
export const launchRequest = z
  .object({ appId: uuid, releaseId: uuid, origin: z.string().max(288), embedded: z.boolean() })
  .strict();
export const exchangeRequest = z
  .object({
    orgId: uuid,
    appId: uuid,
    code: z.string().regex(/^sla_[A-Za-z0-9_-]{32,82}$/),
    environment: z.literal("production"),
  })
  .strict();
const binding = z
  .object({ releaseId: uuid, environment: z.literal("production"), embedded: z.boolean(), origin: z.string() })
  .strict();
export const bridgeRequest = z
  .object({
    operation: z.string().min(1).max(48),
    args: z.record(z.string(), z.unknown()),
    requestKey: z.string().max(128).optional(),
  })
  .strict();

export function httpsOrigin(raw: string) {
  try {
    const u = new URL(raw);
    if (u.origin === raw && u.protocol === "https:" && !u.port && u.hostname.includes(".") && !u.hostname.endsWith("."))
      return u;
  } catch {}
  throw new ForbiddenError("The application needs an exact approved HTTPS origin");
}

async function permittedOrigin(db: Executor, s: Scope, env: SessionContext, origin: string, embedded: boolean) {
  const host = new URL(env.publicUrl).origin;
  if (embedded) {
    if (host !== origin) throw new ForbiddenError();
    return;
  }
  const url = httpsOrigin(origin);
  if (host === origin) throw new ForbiddenError();
  if (env.serviceOrigin) {
    const base = httpsOrigin(env.serviceOrigin);
    if (url.hostname === s.appId + "." + base.hostname) return;
  }
  const [domain] = await db
    .select()
    .from(domains)
    .where(scoped(domains, s, eq(domains.hostname, url.hostname), eq(domains.status, "active")));
  if (!domain) throw new ForbiddenError();
}

export async function launch(db: Database, actor: Caller, env: SessionContext, input: z.infer<typeof launchRequest>) {
  sessionOnly(actor);
  const { appId, releaseId, embedded, origin } = launchRequest.parse(input);
  return db.transaction(async (tx) => {
    const a = await access(tx, actor, appId, true);
    need(a, "run");
    checkRevision(a.app.releaseId, releaseId);
    await permittedOrigin(tx, a.app, env, origin, embedded);
    const code = "sla_" + randomToken(32);
    const expiresAt = new Date(Date.now() + 60_000);
    const envBinding = { releaseId, embedded, environment: "production", origin };
    const rights = (["run", "records", "team", "decide"] as const).filter((r) => a.rights.has(r));
    await tx.insert(credentials).values({
      ...scopeOf(a.app),
      ownerId: actor.userId,
      kind: "launch",
      hash: sha256(code),
      name: "Launch",
      resource: origin,
      rights,
      binding: envBinding,
      expiresAt,
    });
    await event(tx, actor, appId, "launch", { releaseId, environment: "production" });
    return { ...scopeOf(a.app), ...envBinding, code, expiresAt: expiresAt.toISOString() };
  });
}

export async function exchangeLaunch(
  db: Database,
  env: SessionContext,
  origin: string,
  input: z.infer<typeof exchangeRequest>,
  hostSession?: Caller,
) {
  const { orgId, appId, code } = exchangeRequest.parse(input);
  const s = { orgId, appId };
  const rawHash = sha256(code);
  return db.transaction(async (tx) => {
    const [pass] = await tx
      .select()
      .from(credentials)
      .where(
        and(
          eq(credentials.orgId, orgId),
          eq(credentials.appId, appId),
          eq(credentials.resource, origin),
          eq(credentials.hash, rawHash),
          eq(credentials.kind, "launch"),
          gt(credentials.expiresAt, new Date()),
          isNull(credentials.revokedAt),
        ),
      );
    if (!pass) throw new ForbiddenError();
    const b = binding.parse(pass.binding);
    if (b.origin !== origin || b.embedded !== !!hostSession) throw new ForbiddenError();
    if (hostSession) {
      sessionOnly(hostSession);
      if (hostSession.orgId !== orgId || hostSession.userId !== pass.ownerId) throw new ForbiddenError();
    }
    const actor = { orgId, userId: pass.ownerId };
    const a = await access(tx, actor, appId, true);
    need(a, "run");
    checkRevision(a.app.releaseId, b.releaseId);
    await permittedOrigin(tx, s, env, origin, b.embedded);
    const [spent] = await tx
      .update(credentials)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(credentials.id, pass.id),
          eq(credentials.hash, rawHash),
          isNull(credentials.revokedAt),
          gt(credentials.expiresAt, new Date()),
        ),
      )
      .returning({ id: credentials.id });
    if (!spent) throw new ForbiddenError();
    const token = "sls_" + randomToken(32);
    const rights = pass.rights.filter((r) => [...a.rights].some((n) => n === r));
    const expiresAt = new Date(Date.now() + 10 * 60_000);
    await tx.insert(credentials).values({
      ...s,
      ownerId: actor.userId,
      kind: "session",
      name: "App session",
      rights,
      hash: sha256(token),
      binding: b,
      resource: origin,
      expiresAt,
    });
    await event(tx, actor, appId, "open", { releaseId: b.releaseId, environment: b.environment });
    return { ...s, token, expiresAt: expiresAt.toISOString(), releaseId: b.releaseId };
  });
}

/** The host may use its short-lived handle itself. The embedded frame receives only declared output. */
export async function runtimeActor(
  db: Database,
  env: SessionContext,
  s: Scope,
  raw: string,
  origin: string,
  hostSession?: Caller,
): Promise<Caller> {
  if (!/^sls_[\w-]{32,82}$/.test(raw)) throw new ForbiddenError();
  const [token] = await db
    .select()
    .from(credentials)
    .where(
      and(
        eq(credentials.orgId, s.orgId),
        eq(credentials.appId, s.appId),
        eq(credentials.kind, "session"),
        eq(credentials.hash, sha256(raw)),
        eq(credentials.resource, origin),
        gt(credentials.expiresAt, new Date()),
        isNull(credentials.revokedAt),
      ),
    );
  if (!token) throw new ForbiddenError();
  const b = binding.parse(token.binding);
  if (origin !== b.origin || b.embedded !== !!hostSession) throw new ForbiddenError();
  if (hostSession) {
    sessionOnly(hostSession);
    if (hostSession.orgId !== s.orgId || hostSession.userId !== token.ownerId) throw new ForbiddenError();
  }
  await permittedOrigin(db, s, env, origin, b.embedded);
  const actor: Caller = {
    orgId: s.orgId,
    userId: token.ownerId,
    principal: {
      id: token.id,
      kind: token.kind,
      rights: token.rights,
      resource: token.resource,
      appId: s.appId,
      credentialHash: token.hash,
    },
  };
  const a = await access(db, actor, s.appId);
  checkRevision(a.app.releaseId, b.releaseId);
  need(a, "run");
  return actor;
}

export async function currentSession(db: Executor, orgId: string, appId: string | null, raw: Record<string, unknown>) {
  if (!appId) throw new ForbiddenError();
  const b = binding.parse(raw);
  const [current] = await db
    .select({ id: apps.appId })
    .from(apps)
    .where(scoped(apps, { orgId, appId }, eq(apps.releaseId, b.releaseId), isNull(apps.archivedAt)));
  if (!current) throw new ForbiddenError();
}
function grantsOf(manifest: Record<string, unknown>) {
  return Array.isArray(manifest.permissions)
    ? manifest.permissions.filter((p): p is string => typeof p === "string")
    : [];
}
export async function running(db: Database, actor: Caller, appId: string) {
  if (actor.principal?.kind !== "session" || actor.principal.appId !== appId) throw new ForbiddenError();
  const a = await access(db, actor, appId);
  need(a, "run");
  const { release, version } = await active(db, a.app);
  const permissions = grantsOf(version.manifest);
  const identity = permissions.includes("identity") ? { subject: subjectId(a.app, actor.userId) } : null;
  return { a, version, release, permissions, identity };
}
export async function describeRuntime(db: Database, actor: Caller, appId: string, includeAssets = false) {
  const { a, version, permissions, identity, release } = await running(db, actor, appId);
  const r = schema.orgRoles;
  const teams =
    permissions.includes("directory") && a.m.roleIds.length
      ? await db
          .select({ id: r.id, label: r.name })
          .from(r)
          .where(and(eq(r.orgId, a.app.orgId), eq(r.kind, "custom"), inArray(r.id, a.m.roleIds)))
          .orderBy(r.name, r.id)
          .limit(100)
      : [];
  const operations = permissions.includes("data")
    ? effectiveOperations(a, version.manifest).map((t) => ({
        id: t.id,
        description: t.description,
        approval: t.approval,
        inputSchema: t.inputSchema,
        outputSchema: t.outputSchema,
      }))
    : [];
  return {
    ...scopeOf(a.app),
    name: a.app.name,
    releaseId: release.id,
    version: version.sha,
    environment: "production",
    permissions,
    identity,
    teams,
    operations,
    functions: version.manifest.functions ?? [],
    connections: version.manifest.connections ?? [],
    ...(includeAssets
      ? {
          bundle: {
            entry: String(version.manifest.entry),
            files: JSON.parse(version.artifact) as Record<string, string>,
            digest: version.digest,
          },
        }
      : {}),
  };
}
export async function runOperation(
  db: Database,
  actor: Caller,
  appId: string,
  input: z.infer<typeof bridgeRequest>,
  provider?: import("./providers").DatabaseProvider,
) {
  const { permissions } = await running(db, actor, appId);
  if (!permissions.includes("data")) throw new ForbiddenError();
  const { operation, args, requestKey } = bridgeRequest.parse(input);
  return invokeOperation(db, actor, appId, operation, args, requestKey, provider);
}
export async function closeRuntime(db: Database, actor: Caller, appId: string) {
  const p = actor.principal;
  if (p?.kind !== "session" || p.appId !== appId) throw new ForbiddenError();
  await db
    .update(credentials)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(credentials.orgId, actor.orgId),
        eq(credentials.appId, appId),
        eq(credentials.ownerId, actor.userId),
        eq(credentials.id, p.id),
        eq(credentials.hash, p.credentialHash),
      ),
    );
  return { closed: true };
}

/** Preview uses only checked, non-server output. No launch credential, production identity or records. */
export async function previewDraft(db: Database, actor: Caller, input: z.infer<typeof update>) {
  const { appId, draftId, expected } = update.parse(input);
  const a = await access(db, actor, appId);
  const d = await draftFor(db, a, draftId);
  checkRevision(d.head, expected);
  if (!["active", "submitted", "conflict"].includes(d.state)) throw new ForbiddenError();
  const source = await snapshot(db, a.app, d.head);
  const built = await prepare(source.files);
  return {
    draftId,
    revision: d.head,
    environment: "preview",
    bundle: {
      entry: built.manifest.entry,
      digest: built.digest,
      files: JSON.parse(built.artifact) as Record<string, string>,
    },
  };
}
export const serving = z.object({ digest: z.string().regex(/^[a-f0-9]{64}$/), key: filePath }).strict();
export async function authorizeAsset(
  db: Database,
  env: SessionContext,
  s: Scope,
  origin: string,
  token: string,
  input: z.infer<typeof serving>,
) {
  const { digest, key } = serving.parse(input);
  await permittedOrigin(db, s, env, origin, false);
  const [current] = await db
    .select()
    .from(apps)
    .where(scoped(apps, s, isNull(apps.archivedAt)));
  if (!current?.releaseId) throw new NotFoundError();
  const { version, release } = await active(db, current);
  if (version.digest !== digest || !Object.hasOwn(JSON.parse(version.artifact), key)) throw new NotFoundError();
  const listed = version.manifest.publicRoutes;
  if (!["public", "hybrid"].includes(current.audience) || !Array.isArray(listed) || !listed.includes(key)) {
    const actor = await runtimeActor(db, env, s, token, origin);
    const runningNow = await running(db, actor, s.appId);
    if (runningNow.release.id !== release.id) throw new ForbiddenError();
  }
  return { allowed: true };
}
