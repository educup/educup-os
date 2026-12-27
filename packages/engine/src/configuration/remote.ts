import { and, eq, isNull, schema } from "@agenteschat/db";
import { z } from "zod";
import type { ConnectorConnection, ConnectorDeps } from "../connectors/connections";
import { type CustomDeps, connectCustomServer } from "../connectors/custom";
import { checkRequestHeaders } from "../connectors/request-headers";
import { assertPublicHttpsUrl } from "../net-guard";
import { can } from "../organizations";
import { openItemValue } from "../vault/seal";
import {
  activeMember,
  auditSource,
  type ConfigDeps,
  configEnabled,
  denied,
  managedConfigurationSource,
  type Principal,
  resources,
  stale,
  unavailable,
  validate,
} from "./access";
import { alternatives, ConfigError, configId, type SourceResource } from "./contract";

export type VaultLink = {
  sourceId: string;
  resourceId: string;
  version: number;
  endpoint: string;
  itemId: string;
  actorId: string;
};
const { vaultItems } = schema;
export const configurationConnectInput = z.strictObject({
  baseRevision: z.int().nonnegative(),
  resourceId: z.uuid(),
  endpoint: configId,
  url: z.string().url(),
  confirm: z.literal(true),
  vaultReference: configId.optional(),
  client: z.enum(["mobile", "desktop", "web"]).default("web"),
});
export async function connectConfiguration(
  deps: ConfigDeps,
  custom: CustomDeps,
  who: Principal,
  id: string,
  raw: unknown,
) {
  configEnabled(deps);
  const data = validate(configurationConnectInput, raw);
  const source = await managedConfigurationSource(deps.db, who, id);
  if (source.revision !== data.baseRevision || !source.enabled) throw stale();
  const [row] = await deps.db
    .select()
    .from(resources)
    .where(
      and(
        eq(resources.orgId, who.orgId),
        eq(resources.sourceId, id),
        eq(resources.id, data.resourceId),
        isNull(resources.retiredAt),
      ),
    );
  if (!row) throw unavailable();
  const spec = row.spec as SourceResource;
  if (spec.kind !== "mcp-server") throw unavailable();
  const target = alternatives(spec).find((x) => x.name === data.endpoint)?.endpoint;
  if (!target || target.transport !== "streamable-http" || target.url !== data.url) throw denied();
  await assertPublicHttpsUrl(target.url, custom.resolveHost);
  const auth = target.authentication;
  let vaultLink: VaultLink | undefined;
  if (auth.type === "api-key" || auth.type === "bearer") {
    if (data.vaultReference !== auth.reference) throw denied();
    if (!source.ownerUserId && !can(await activeMember(deps.db, who), "manage_credentials")) throw denied();
    // A provider is authorized for its own endpoint by a person. A credential name in a manifest
    // can never grant that right. An agent-specific Vault ceiling cannot be widened by a connector.
    const [item] = await deps.db
      .select({ id: vaultItems.id })
      .from(vaultItems)
      .where(
        and(
          eq(vaultItems.orgId, who.orgId),
          source.ownerUserId ? eq(vaultItems.ownerUserId, who.userId) : isNull(vaultItems.ownerUserId),
          eq(vaultItems.kind, "key"),
          eq(vaultItems.keyName, auth.reference),
          isNull(vaultItems.connectionId),
          eq(vaultItems.allAgents, true),
          eq(vaultItems.missing, false),
        ),
      );
    if (!item)
      throw new ConfigError(
        "vault_reference",
        "Select an available built-in Vault key with the same scope and explicit permission for all agents.",
        409,
      );
    vaultLink = {
      sourceId: id,
      resourceId: row.id,
      version: row.version,
      endpoint: data.endpoint,
      itemId: item.id,
      actorId: who.userId,
    };
  }
  const started = await connectCustomServer(custom, who.userId, who.orgId, {
    label: row.name,
    serverUrl: target.url,
    personal: source.scope === "personal",
    initialAgentIds: [],
    returnTo:
      data.client === "mobile"
        ? "app:connectors"
        : (data.client === "desktop" ? "desktop:" : "") + "/org/" + who.orgId + "/settings/connectors",
    ...(vaultLink ? { configurationVault: vaultLink } : {}),
  });
  await auditSource(deps.db, source, who, "connection_started", {
    resource: row.id,
    version: row.version,
    result: started.status,
  });
  return started;
}
/** Resolve the opaque, encrypted reference at the last moment. Disconnect, suspension, a changed
 * endpoint, withdrawal of Vault access or moving the item between scopes revoke it immediately. */
export async function configurationHeaders(
  deps: ConnectorDeps,
  c: ConnectorConnection,
  link: VaultLink,
): Promise<Record<string, string>> {
  if (process.env.EDUCUP_CONFIGURATION_SOURCES === "off" || c.revokedAt || c.status !== "active") throw denied();
  const who = { orgId: c.orgId, userId: link.actorId };
  const s = await managedConfigurationSource(deps.db, who, link.sourceId);
  if (
    !s.enabled ||
    s.ownerUserId !== c.ownerUserId ||
    (!s.ownerUserId && !can(await activeMember(deps.db, who), "manage_credentials"))
  )
    throw denied();
  const [row] = await deps.db
    .select({ spec: resources.spec })
    .from(resources)
    .where(
      and(
        eq(resources.sourceId, s.id),
        eq(resources.id, link.resourceId),
        eq(resources.version, link.version),
        isNull(resources.retiredAt),
      ),
    );
  const spec = row?.spec as SourceResource | undefined;
  if (spec?.kind !== "mcp-server") throw denied();
  const target = alternatives(spec).find((x) => x.name === link.endpoint)?.endpoint;
  if (!target || target.transport !== "streamable-http" || new URL(target.url).href !== c.serverUrl) throw denied();
  const auth = target.authentication;
  if (auth.type !== "api-key" && auth.type !== "bearer") throw denied();
  const [item] = await deps.db
    .select()
    .from(vaultItems)
    .where(
      and(
        eq(vaultItems.orgId, c.orgId),
        eq(vaultItems.id, link.itemId),
        eq(vaultItems.kind, "key"),
        eq(vaultItems.keyName, auth.reference),
        eq(vaultItems.missing, false),
        isNull(vaultItems.connectionId),
        eq(vaultItems.allAgents, true),
        s.ownerUserId ? eq(vaultItems.ownerUserId, s.ownerUserId) : isNull(vaultItems.ownerUserId),
      ),
    );
  if (!item) throw denied();
  const value = await openItemValue(deps, item);
  if (!value || /[\r\n\0]/.test(value)) throw denied();
  if (auth.type === "bearer") return { authorization: "Bearer " + value };
  if (!auth.header) throw denied();
  return checkRequestHeaders([{ name: auth.header, value }], false);
}
