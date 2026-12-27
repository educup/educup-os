import { and, type Database, desc, type Executor, eq, gt, inArray, isNull, or, schema } from "@agenteschat/db";
import { z } from "zod";
import { appPrincipal, authenticateAppBearer, scopesHeld } from "../apps/grants";
import { appSecretHash, appsUrls, oauthResource, STUDIO_ACCESS_PREFIX } from "../apps/urls";
import { randomToken, sha256 } from "../crypto";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import {
  access,
  administer,
  type Caller,
  credentials,
  event,
  label,
  membership,
  need,
  sessionOnly,
  uuid,
} from "./access";

const development = ["source", "edit", "review", "publish", "create"] as const;
const business = ["run", "records", "team", "decide"] as const;
export const tokenRequest = z
  .object({
    appId: uuid.optional(),
    purpose: z.enum(["business", "development"]),
    kind: z.enum(["personal", "service"]),
    name: label,
    days: z.number().int().min(1).max(90),
    rights: z
      .array(z.enum([...development, ...business]))
      .min(1)
      .max(9),
  })
  .strict();
export const resourceFor = (origin: string, appId?: string) =>
  appsUrls(origin).resource + "/apps" + (appId ? "/" + appId : "");
export function oauthRights(resource: string, canWrite: boolean) {
  if (resource.endsWith("/apps")) return canWrite ? [...development] : ["source"];
  return canWrite ? [...business] : ["run", "team"];
}
const { appGrants: g, appTokens: t } = schema;
export async function currentOAuth(db: Executor, actor: Caller) {
  const p = actor.principal;
  if (!p || p.kind !== "oauth") throw new ForbiddenError();
  const [row] = await db
    .select({ scopes: t.scopes, allowed: g.scopes })
    .from(t)
    .innerJoin(g, eq(g.id, t.grantId))
    .where(
      and(
        eq(t.familyId, p.id),
        eq(t.tokenHash, p.credentialHash),
        eq(t.kind, "access"),
        isNull(t.revokedAt),
        gt(t.expiresAt, new Date()),
        eq(g.resource, p.resource),
        eq(g.userId, actor.userId),
        eq(g.orgId, actor.orgId),
        isNull(g.revokedAt),
        isNull(g.agentId),
      ),
    );
  if (!row || !row.scopes?.includes("read") || !row.allowed.includes("read")) throw new ForbiddenError();
  const allowed = oauthRights(p.resource, row.scopes.includes("write") && row.allowed.includes("write"));
  if (p.rights.some((r) => !allowed.includes(r))) throw new ForbiddenError();
}

/** A queued action is bound to a token id or to the OAuth family. Rotation keeps the family,
 * while grant revocation or removal of write permission invalidates any outstanding decision. */
export async function liveDeveloper(db: Executor, orgId: string, appId: string, ownerId: string, id: string) {
  const [token] = await db
    .select()
    .from(credentials)
    .where(
      and(
        eq(credentials.orgId, orgId),
        eq(credentials.ownerId, ownerId),
        eq(credentials.id, id),
        eq(credentials.kind, "development"),
        or(isNull(credentials.appId), eq(credentials.appId, appId)),
        isNull(credentials.revokedAt),
        gt(credentials.expiresAt, new Date()),
      ),
    );
  if (token) return token.rights.includes("edit");
  const rows = await db
    .select({ resource: g.resource, scopes: t.scopes, allowed: g.scopes })
    .from(t)
    .innerJoin(g, eq(g.id, t.grantId))
    .where(
      and(
        eq(t.familyId, id),
        eq(g.orgId, orgId),
        eq(g.userId, ownerId),
        isNull(g.revokedAt),
        isNull(g.agentId),
        isNull(t.revokedAt),
        gt(t.expiresAt, new Date()),
      ),
    );
  return rows.some(
    (r) => r.resource.endsWith("/mcp/apps") && r.allowed.includes("write") && r.scopes?.includes("write"),
  );
}

export async function createKey(db: Database, actor: Caller, origin: string, input: z.infer<typeof tokenRequest>) {
  sessionOnly(actor);
  const { appId, purpose, name, days, rights, kind } = tokenRequest.parse(input);
  const dev = purpose === "development";
  if ((!dev && !appId) || (dev && kind === "service"))
    throw new ValidationError("Use a named app for a business service");
  const allowed: readonly string[] = dev ? development : business;
  if (rights.some((r) => !allowed.includes(r)) || !rights.includes(dev ? "source" : "run"))
    throw new ValidationError("Check the token profile and grants");
  return db.transaction(async (tx) => {
    const m = await membership(tx, actor);
    if (appId) {
      const a = await access(tx, actor, appId, true);
      if (kind === "service") need(a, "tokens");
      for (const right of rights) {
        if (right === "create" || !a.rights.has(right)) throw new ForbiddenError();
      }
    } else if (!dev || !administer(m)) throw new ForbiddenError();
    const resource = resourceFor(origin, dev ? undefined : appId);
    const token = (dev ? "std_" : "stb_") + randomToken(32);
    const expiresAt = new Date(Date.now() + days * 86400000);
    const [result] = await tx
      .insert(credentials)
      .values({
        orgId: actor.orgId,
        appId,
        hash: sha256(token),
        resource,
        kind: dev ? "development" : kind,
        ownerId: actor.userId,
        name,
        rights,
        expiresAt,
      })
      .returning({ id: credentials.id });
    if (!result) throw new ForbiddenError();
    await event(tx, actor, appId ?? actor.orgId, "token_create", { keyId: result.id });
    return { id: result.id, token, resource, expiresAt: expiresAt.toISOString() };
  });
}

const issued = inArray(credentials.kind, ["development", "personal", "service"]);
export async function listKeys(db: Database, actor: Caller, appId?: string) {
  sessionOnly(actor);
  const m = await membership(db, actor);
  const manager = appId ? (await access(db, actor, appId)).rights.has("tokens") : administer(m);
  const c = credentials;
  return db
    .select({
      id: c.id,
      kind: c.kind,
      name: c.name,
      ownerId: c.ownerId,
      rights: c.rights,
      resource: c.resource,
      expiresAt: c.expiresAt,
      lastUsedAt: c.lastUsedAt,
      revokedAt: c.revokedAt,
    })
    .from(c)
    .where(
      and(
        eq(c.orgId, actor.orgId),
        appId ? eq(c.appId, appId) : isNull(c.appId),
        manager ? undefined : eq(c.ownerId, actor.userId),
        issued,
      ),
    )
    .orderBy(desc(c.createdAt))
    .limit(200);
}
export async function revokeKey(db: Database, actor: Caller, keyId: string) {
  sessionOnly(actor);
  return db.transaction(async (tx) => {
    const m = await membership(tx, actor);
    const [token] = await tx
      .select()
      .from(credentials)
      .where(and(eq(credentials.id, keyId), eq(credentials.orgId, actor.orgId), issued));
    if (!token) throw new NotFoundError();
    if (token.ownerId !== actor.userId) {
      if (token.appId) need(await access(tx, actor, token.appId), "tokens");
      else if (!administer(m)) throw new ForbiddenError();
    }
    if (!token.revokedAt) {
      await tx
        .update(credentials)
        .set({ revokedAt: new Date() })
        .where(and(eq(credentials.id, keyId), eq(credentials.orgId, actor.orgId)));
      await event(tx, actor, token.appId ?? actor.orgId, "token_revoke", { keyId });
    }
    return { id: keyId, revoked: true };
  });
}

export async function authenticate(
  db: Database,
  header: string | undefined,
  origin: string,
  appId?: string,
): Promise<Caller | null> {
  const raw = /^Bearer\s+(\S+)$/i.exec(header ?? "")?.[1] ?? "";
  if (!raw || raw.length > 256) return null;
  const resource = resourceFor(origin, appId);
  let actor: Caller;
  if (raw.startsWith(STUDIO_ACCESS_PREFIX)) {
    const canonical = oauthResource(origin, resource, true);
    if (!canonical) return null;
    const row = await authenticateAppBearer(db, header, canonical);
    if (!row) return null;
    const principal = await appPrincipal(db, row);
    if (!principal || principal.refusal || !principal.scopes.includes("read")) return null;
    actor = {
      orgId: principal.orgId,
      userId: principal.userId,
      principal: {
        id: row.tokenFamily,
        kind: "oauth",
        resource: canonical,
        appId: appId ?? null,
        credentialHash: appSecretHash(raw),
        rights: oauthRights(canonical, scopesHeld(row).includes("write")),
      },
    };
  } else {
    if (!raw.startsWith(appId ? "stb_" : "std_")) return null;
    const [row] = await db
      .select()
      .from(credentials)
      .where(
        and(
          eq(credentials.hash, sha256(raw)),
          eq(credentials.resource, resource),
          isNull(credentials.revokedAt),
          gt(credentials.expiresAt, new Date()),
          appId
            ? and(eq(credentials.appId, appId), inArray(credentials.kind, ["personal", "service"]))
            : eq(credentials.kind, "development"),
        ),
      );
    if (!row) return null;
    actor = {
      orgId: row.orgId,
      userId: row.ownerId,
      principal: {
        id: row.id,
        kind: row.kind,
        resource,
        appId: row.appId,
        rights: row.rights,
        credentialHash: row.hash,
      },
    };
  }
  try {
    await membership(db, actor);
    if (appId) need(await access(db, actor, appId), "run");
    else if (actor.principal?.appId) need(await access(db, actor, actor.principal.appId), "source");
  } catch (e) {
    if (e instanceof ForbiddenError || e instanceof NotFoundError) return null;
    throw e;
  }
  if (actor.principal && actor.principal.kind !== "oauth")
    await db
      .update(credentials)
      .set({ lastUsedAt: new Date() })
      .where(and(eq(credentials.orgId, actor.orgId), eq(credentials.id, actor.principal.id)));
  return actor;
}
