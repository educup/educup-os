import { timingSafeEqual } from "node:crypto";
import type { BlobStore, BlobStoreResolver } from "@agenteschat/adapters";
import type { Database } from "@agenteschat/db";
import { recordAudit } from "../audit";
import { externalFileLinkSignature } from "../crypto";
import { contextRead } from "./context";
import type { ExternalAgentPrincipal } from "./principal";
import { linkPrincipal } from "./principal";
import { assertExternalMayWork } from "./traffic";

/**
 * Download links for an external agent's attachments (ADR 0281, addendum 2026-12-19): `get_attachment_link` on `/mcp`
 * mints `{PUBLIC_URL}/api/external-agent-files/{payload}.{signature}`, good for ten minutes, so a whole file is one
 * HTTP GET and its bytes never pass through the agent's context. The link is a capability: every GET rebuilds the
 * principal it was minted as and runs the same read as `download_attachment`, so a revoked token or connection, a
 * narrowed reach, a removed member or a newer version ends it at once. Every download that opens is audited.
 */
export const EXTERNAL_FILE_LINK_SECONDS = 600;
export const EXTERNAL_FILE_LINK_PATH = "/api/external-agent-files/";

/** What a link names: the principal it was minted as and the exact read it repeats. Ids only, never content. */
export interface ExternalFileLinkClaims {
  orgId: string;
  agentId: string;
  principal: string;
  grantId: string | null;
  grantGeneration: number | null;
  tokenId: string | null;
  attachmentId: string;
  messageId: string;
  version: number;
  requestMessageId: string | null;
  wakeId: string | null;
  expires: number;
}

/** The read a link repeats, as `contextRead` takes it. */
export interface ExternalFileQuery {
  attachment_id: string;
  message_id: string;
  version: number;
  request_message_id?: string;
  wake_id?: string;
}

export function mintExternalFileLink(
  deps: { secret: string; publicUrl: string },
  p: ExternalAgentPrincipal,
  q: ExternalFileQuery,
  now = Date.now(),
) {
  const expires = Math.floor(now / 1000) + EXTERNAL_FILE_LINK_SECONDS;
  const claims: ExternalFileLinkClaims = {
    orgId: p.orgId,
    agentId: p.agentId,
    principal: p.principal,
    grantId: p.grantId,
    grantGeneration: p.grantGeneration,
    tokenId: p.tokenId,
    attachmentId: q.attachment_id,
    messageId: q.message_id,
    version: q.version,
    requestMessageId: q.request_message_id ?? null,
    wakeId: q.wake_id ?? null,
    expires,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = externalFileLinkSignature(deps.secret, payload);
  return {
    url: `${deps.publicUrl.replace(/\/$/, "")}${EXTERNAL_FILE_LINK_PATH}${payload}.${signature}`,
    expires_at: new Date(expires * 1000).toISOString(),
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (x: unknown): x is string => typeof x === "string" && UUID.test(x);
const idOrNull = (x: unknown): x is string | null => x === null || id(x);

/** The claims of a link signed by this server and still good; null otherwise. */
export function readExternalFileLink(secret: string, token: string, now = Date.now()): ExternalFileLinkClaims | null {
  const [payload = "", signature = "", extra] = token.split(".");
  if (extra !== undefined || !payload || !signature) return null;
  const expected = externalFileLinkSignature(secret, payload);
  if (signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected)))
    return null;
  let c: Partial<Record<keyof ExternalFileLinkClaims, unknown>>;
  try {
    c = JSON.parse(Buffer.from(payload, "base64url").toString());
  } catch {
    return null;
  }
  if (!c || typeof c !== "object") return null;
  if (!id(c.orgId) || !id(c.agentId) || !id(c.attachmentId) || !id(c.messageId)) return null;
  if (typeof c.principal !== "string" || !idOrNull(c.grantId) || !idOrNull(c.requestMessageId)) return null;
  if (!idOrNull(c.wakeId) || !(c.tokenId === null || typeof c.tokenId === "string")) return null;
  if (!(c.grantGeneration === null || Number.isSafeInteger(c.grantGeneration))) return null;
  if (!Number.isSafeInteger(c.version) || (c.version as number) < 1) return null;
  if (typeof c.expires !== "number" || c.expires * 1000 < now) return null;
  return c as ExternalFileLinkClaims;
}

export interface OpenedExternalFile {
  store: BlobStore;
  key: string;
  size: number;
  contentType: string;
  filename: string;
}

/**
 * The file a link names, after the same checks as `download_attachment` made as the principal it was minted as, and
 * the download recorded in the audit log. Null: not good, or no longer readable (the route answers 404 either way).
 */
export async function openExternalFileLink(
  deps: { db: Database; blobs?: BlobStoreResolver; secret: string },
  token: string,
  now = Date.now(),
): Promise<OpenedExternalFile | null> {
  const claims = readExternalFileLink(deps.secret, token, now);
  if (!claims || !deps.blobs) return null;
  const p = await linkPrincipal(deps.db, claims);
  if (!p) return null;
  try {
    await assertExternalMayWork(deps.db, p);
    const read = await contextRead(deps, p, "attachment_file", {
      attachment_id: claims.attachmentId,
      message_id: claims.messageId,
      version: claims.version,
      ...(claims.requestMessageId ? { request_message_id: claims.requestMessageId } : {}),
      ...(claims.wakeId ? { wake_id: claims.wakeId } : {}),
    });
    if (!("file" in read) || !read.file) return null;
    const { file } = read;
    const store = await deps.blobs.forConfig(p.orgId, file.storage);
    await recordAudit(deps.db, {
      orgId: p.orgId,
      actor: { type: "agent", id: p.agentId },
      action: "external_agent.attachment_downloaded",
      target: { type: "artifact", id: file.id },
      channelId: file.channelId,
      details: { via: "link", messageId: file.messageId, version: file.version, size: file.size },
    });
    return {
      store,
      key: file.key,
      size: file.size,
      contentType: file.type,
      filename: file.name ?? "file",
    };
  } catch {
    return null;
  }
}
