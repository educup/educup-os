import { randomUUID } from "node:crypto";
import type { Database } from "@agenteschat/db";
import { exportJWK, generateKeyPair, importJWK, SignJWT } from "jose";
import { z } from "zod";
import { ForbiddenError, ValidationError } from "../errors";
import { type Caller, type Scope, uuid } from "./access";
import type { DataGrant } from "./providers";
import { httpsOrigin, running } from "./runtime";

const coordinate = z.string().regex(/^[\w-]{43}$/);
const key = z
  .object({
    kty: z.literal("EC"),
    crv: z.literal("P-256"),
    kid: z.string().regex(/^[a-zA-Z0-9_.-]{1,64}$/),
    x: coordinate,
    y: coordinate,
    alg: z.literal("ES256"),
    use: z.literal("sig"),
  })
  .strict();
const ring = z.object({ active: key.extend({ d: coordinate }), previous: z.array(key).max(5) }).strict();
type Ring = z.infer<typeof ring>;
export type IssuerSettings = { publicUrl: string; signingKeys?: string };

export const appIssuer = (env: IssuerSettings, s: Scope) =>
  httpsOrigin(new URL(env.publicUrl).origin).origin +
  "/api/apps/identity/" +
  uuid.parse(s.orgId) +
  "/" +
  uuid.parse(s.appId) +
  "/production";
function keys(raw?: string) {
  try {
    const parsed = ring.parse(JSON.parse(raw ?? ""));
    const all = [parsed.active, ...parsed.previous];
    if (all.length !== new Set(all.map((k) => k.kid)).size) throw new Error("duplicate");
    return parsed;
  } catch {
    throw new ValidationError("Configure the Apps identity provider first", "app_provider_unconfigured");
  }
}
function publicPart({ d: _, ...pub }: Ring["active"]) {
  return pub;
}
export function publicSigningKeys(env: IssuerSettings) {
  const { active, previous } = keys(env.signingKeys);
  return { keys: [publicPart(active), ...previous] };
}

export async function rotateIssuer(current?: string): Promise<Ring> {
  const previous = current ? publicSigningKeys({ publicUrl: "", signingKeys: current }).keys.slice(0, 5) : [];
  const pair = await generateKeyPair("ES256", { extractable: true });
  return ring.parse({
    active: { ...(await exportJWK(pair.privateKey)), use: "sig", alg: "ES256", kid: randomUUID() },
    previous,
  });
}

export function discoveryDocument(env: IssuerSettings, s: Scope) {
  const issuer = appIssuer(env, s);
  publicSigningKeys(env);
  return {
    issuer,
    jwks_uri: issuer + "/.well-known/jwks.json",
    id_token_signing_alg_values_supported: ["ES256"],
    subject_types_supported: ["pairwise"],
    claims_supported: ["iss", "sub", "aud", "exp", "iat", "org_id", "app_id", "environment", "role", "release_id"],
  };
}

/** Keep this short-lived assertion inside the managed data adapter. The browser never needs an
 * administrator credential or a token that can bypass the live membership check at the gateway. */
export async function providerAssertion(db: Database, actor: Caller, appId: string, env: IssuerSettings) {
  const { a, identity, release, permissions } = await running(db, actor, appId);
  if (a.app.backend !== "managed" || !identity || !permissions.includes("data")) throw new ForbiddenError();
  return applicationAssertion(env, { orgId: actor.orgId, appId }, identity.subject, release.id);
}

export async function applicationAssertion(
  env: IssuerSettings,
  scope: Scope,
  subject: string,
  releaseId: string,
  grant?: DataGrant,
  capability?: { capability: "storage"; file_action: "put" | "get" | "remove"; file_digest: string },
) {
  const { active } = keys(env.signingKeys);
  const privateKey = await importJWK(active, "ES256");
  const now = Math.floor(Date.now() / 1000);
  const issuer = appIssuer(env, scope);
  return new SignJWT({
    role: "authenticated",
    org_id: scope.orgId,
    app_id: scope.appId,
    environment: "production",
    release_id: uuid.parse(releaseId),
    ...capability,
    ...(grant
      ? {
          collection: grant.collection,
          teams: grant.teams,
          permission: grant.permission,
          operation: grant.handler,
          phase: grant.phase,
          receipt: grant.receipt,
        }
      : {}),
  })
    .setProtectedHeader({ alg: "ES256", kid: active.kid, typ: "JWT" })
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .setAudience(issuer)
    .setIssuer(issuer)
    .setSubject(uuid.parse(subject))
    .setJti(randomUUID())
    .sign(privateKey);
}
/** A separate audience without a database role. The assertion is valid only for these request bytes. */
export async function edgeAssertion(
  env: IssuerSettings,
  s: Scope,
  input: { project: string; subject: string; releaseId: string; digest: string; body: string; probe: boolean },
) {
  const { active } = keys(env.signingKeys);
  const issuer = appIssuer(env, s);
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    capability: "function",
    environment: "production",
    org_id: s.orgId,
    app_id: s.appId,
    release_id: uuid.parse(input.releaseId),
    project_ref: input.project,
    body: input.body,
    purpose: input.probe ? "probe" : "call",
  })
    .setProtectedHeader({ alg: "ES256", kid: active.kid, typ: "JWT" })
    .setIssuedAt(now)
    .setExpirationTime(now + 30)
    .setIssuer(issuer)
    .setAudience(issuer + "/functions/" + input.digest)
    .setSubject(uuid.parse(input.subject))
    .setJti(randomUUID())
    .sign(await importJWK(active, "ES256"));
}
