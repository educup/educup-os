import { and, eq, isNull, schema, sql } from "@agenteschat/db";
import { type ConnectorDeps, openConnectionSecret } from "./connectors/connections";
import { NotFoundError } from "./errors";
import type { SupportAccount } from "./support-inbox";
import { intercomConversation } from "./support-intercom";
import { supportRecipient } from "./support-visibility";

const { connectorConnections: k, supportAccounts: a, supportConversations: c } = schema;
const unavailable = () => new NotFoundError("Conversation unavailable");
type Target = SupportAccount & { userId: string; externalId: string; version: number };
type Deps = Pick<ConnectorDeps, "db" | "http" | "keyWrappers">;

// REST opt-in applies only to this shared installation revision. Never reuse resource-bound MCP OAuth or custom headers.
async function authorize({ db }: Deps, s: Target) {
  const [row] = await db
    .select({ connection: k, queue: c.queueId, updatedAt: c.updatedAt })
    .from(k)
    .innerJoin(a, and(eq(a.orgId, k.orgId), eq(a.connectionId, k.id)))
    .innerJoin(c, and(eq(c.orgId, a.orgId), eq(c.connectionId, a.connectionId)))
    .where(
      and(
        eq(k.id, s.connectionId),
        eq(k.orgId, s.orgId),
        isNull(k.ownerUserId),
        isNull(k.revokedAt),
        eq(k.status, "active"),
        eq(k.authType, "api_key"),
        isNull(k.resource),
        isNull(k.composioAccountId),
        eq(a.provider, "intercom"),
        sql`date_trunc('milliseconds',${k.updatedAt})=${a.restGrantAt}`,
        eq(c.externalId, s.externalId),
        eq(c.version, s.version),
        supportRecipient(
          sql`${s.orgId}`,
          sql`${s.userId}`,
          sql`${s.connectionId}`,
          sql`${s.externalId}`,
          sql`${String(s.version)}`,
        ),
      ),
    );
  if (!row) throw unavailable();
  const origin =
    row.connection.serverUrl === "https://mcp.eu.intercom.com/mcp"
      ? "https://api.eu.intercom.io"
      : row.connection.serverUrl === "https://mcp.intercom.com/mcp"
        ? "https://api.intercom.io"
        : null;
  if (!origin) throw unavailable();
  return { ...row, origin };
}
export async function supportDetail(deps: Deps, s: Target, page: number, signal: AbortSignal) {
  const before = await authorize(deps, s);
  const verify = async () => {
    signal.throwIfAborted();
    const current = await authorize(deps, s);
    if (
      before.origin !== current.origin ||
      before.connection.secretCiphertext !== current.connection.secretCiphertext ||
      current.queue !== before.queue ||
      current.updatedAt.getTime() !== before.updatedAt.getTime()
    )
      throw unavailable();
  };
  const secret = await openConnectionSecret(deps.keyWrappers, before.connection);
  if (!secret?.apiKey || secret.headers) throw unavailable();
  const read = intercomConversation(async (path, headers) => {
    await verify();
    const response = await (deps.http ?? fetch)(before.origin + path, {
      headers: { ...headers, authorization: `Bearer ${secret.apiKey}` },
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw unavailable();
    }
    return response.json();
  });
  const { summary, parts, next } = await read(s.externalId, page).catch(() => {
    throw unavailable();
  });
  if (summary.queueId !== before.queue || summary.updatedAt.getTime() !== before.updatedAt.getTime())
    throw unavailable();
  await verify();
  return { parts: parts.map((p) => ({ ...p, createdAt: p.createdAt.toISOString() })), next };
}
