import { and, type Database, eq, gt, isNotNull, isNull, or, schema, sql } from "@agenteschat/db";
import { sha256 } from "../crypto";
import { ForbiddenError } from "../errors";
import { type ExternalAgentPrincipal, tokenPrincipal } from "./principal";

const { appGrants: g, appTokens: t, t3Bindings: b, externalAgents: e } = schema;
type Binding = typeof b.$inferSelect;
export type T3Access = NonNullable<
  NonNullable<typeof schema.externalAgentWakes.$inferSelect.contextSources>["t3Access"]
>;

// A public matching code, never a bearer. Distinguish separate consents to the same registered client.
// Refresh stays in the same family. Reconnecting either side changes the code.
async function connections(db: Database, r: Binding, tokenId?: string, lock = false) {
  const query = db
    .select({
      id: g.id,
      generation: g.generation,
      client: g.clientId,
      name: g.displayName,
      family: t.familyId,
      token: t.id,
    })
    .from(g)
    .innerJoin(t, and(eq(t.grantId, g.id), eq(t.orgId, g.orgId)))
    .where(
      and(
        eq(g.orgId, r.orgId),
        eq(g.agentId, r.agentId),
        eq(g.userId, r.owner),
        eq(g.kind, "oauth"),
        isNotNull(g.clientId),
        isNull(g.revokedAt),
        eq(t.kind, "access"),
        isNull(t.revokedAt),
        or(isNull(t.expiresAt), gt(t.expiresAt, new Date())),
        sql`'read' = any(coalesce(${t.scopes}, ${g.scopes}))`,
        tokenId ? eq(t.id, tokenId) : undefined,
      ),
    );
  const rows = await (lock ? query.for("share") : query);
  return rows.map((row) => ({
    ...row,
    code: familyCode(r, row),
  }));
}

export async function t3Choices(db: Database, r: Binding) {
  if (!r.threadId || !r.projectId) return [];
  const choices = new Map<string, string>();
  for (const row of await connections(db, r)) choices.set(row.code, row.name);
  return Array.from(choices, ([value, label]) => ({ value, label }));
}

export async function verifyT3OAuth(db: Database, p: ExternalAgentPrincipal) {
  if (!p.t3 || !p.grantId || !p.tokenId || !p.scopes.includes("read")) return { verified: false };
  const tokenId = p.tokenId;
  return db.transaction(async (tx) => {
    const [r] = await tx
      .select()
      .from(b)
      .where(and(eq(b.orgId, p.orgId), eq(b.agentId, p.agentId)))
      .for("update");
    if (!r?.threadId || !r.projectId) return { verified: false };
    const [row] = await connections(tx, r, tokenId, true);
    if (!row || row.id !== p.grantId || row.generation !== p.grantGeneration) return { verified: false };
    const verified = r.reverseOAuth?.code === row.code;
    if (verified && r.reverseOAuth)
      await tx
        .update(b)
        .set({ reverseOAuth: { ...r.reverseOAuth, verifiedAt: new Date().toISOString() } })
        .where(eq(b.agentId, p.agentId));
    return { verified, code: row.code };
  });
}

export async function t3Proof(db: Database, p: ExternalAgentPrincipal, r: Binding): Promise<T3Access | null> {
  if (!p.grantId) return { principal: p.principal, tokenId: null, link: null };
  if (!p.tokenId || !r.reverseOAuth?.verifiedAt) return null;
  const [row] = await connections(db, r, p.tokenId);
  if (!row || row.id !== p.grantId || row.generation !== p.grantGeneration || row.code !== r.reverseOAuth.code)
    return null;
  return { principal: p.principal, tokenId: p.tokenId, link: r.reverseOAuth.link };
}

// Called with the wake and binding locked. Hold the credential rows through the final post.
export async function requireT3Delivery(db: Database, r: Binding, proof: T3Access) {
  if (proof.tokenId) {
    const [row] = await connections(db, r, proof.tokenId, true);
    if (
      !row ||
      !r.reverseOAuth?.verifiedAt ||
      r.reverseOAuth.link !== proof.link ||
      r.reverseOAuth.code !== row.code ||
      proof.principal !== `grant:${row.id}`
    )
      throw new ForbiddenError();
  } else {
    const [row] = await db
      .select({ hash: e.tokenHash })
      .from(e)
      .where(and(eq(e.orgId, r.orgId), eq(e.agentId, r.agentId)))
      .for("share");
    if (!row?.hash || tokenPrincipal(r.agentId, row.hash) !== proof.principal) throw new ForbiddenError();
  }
}

// A consent screen authorizes exactly the bridge it showed, even across unlink and relink.
export function bridgeChoice(r: Binding, requestId: string) {
  if (!r.threadId || !r.projectId || !r.credential || !r.expires || r.expires.getTime() <= Date.now()) return undefined;
  return sha256(
    JSON.stringify([requestId, r.orgId, r.owner, r.agentId, r.generation, r.projectId, r.threadId, r.oauthRevision]),
  );
}

export function familyCode(r: Binding, row: { client: string | null; id: string; generation: number; family: string }) {
  return sha256(
    JSON.stringify([
      "t3-context",
      r.generation,
      r.orgId,
      r.agentId,
      r.owner,
      row.client,
      row.id,
      row.generation,
      row.family,
    ]),
  ).slice(0, 24);
}
