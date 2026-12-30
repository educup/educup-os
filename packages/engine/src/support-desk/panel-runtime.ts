import { and, type Executor, eq, inArray, isNull, schema } from "@agenteschat/db";
import { reachesAgent } from "../audience";
import { recordAudit } from "../audit";
import { exposedToolName } from "../connectors/catalog";
import { toolPrefixOfConnection } from "../connectors/connections";
import { customScope } from "../connectors/custom";
import { CALLER_META_KEY } from "../connectors/mcp";
import type { PanelAction } from "../connectors/panel-action";
import { type PanelInstallation, projectPanel, UnsupportedPanelDisplay } from "../connectors/panels";
import { signJwtHs256 } from "../crypto";
import { ValidationError } from "../errors";
import { type InstallationContextV1, sameInstallation } from "../installation-context";
import { can } from "../organizations";
import { canonicalJson, validateJson } from "../tools/json-schema";
import { freshGrantedKeys, isAllowed, toolAccess } from "../tools/scopes";
import { activeSubject } from "./detail";
import { contact } from "./normalize";
import {
  checked,
  config,
  endpoint,
  locate,
  panelConnection,
  placements,
  ruleAllows,
  type ToolGrant,
  withPanel,
} from "./panel-catalog";
import {
  authorizeCase,
  hash,
  missing,
  parse,
  type SupportDeps,
  scoped,
  stale,
  supportMember,
  type Target,
} from "./policy";
import { targetId } from "./provider";

type Access = Awaited<ReturnType<typeof authorizeCase>>;
const intersects = (list: string[], roles: string[]) => list.some((v) => roles.includes(v));
function mayUse(access: Access, roles: string[], tool: ToolGrant, review = false) {
  if (review ? !intersects(tool.reviewers, roles) : tool.roles.length > 0 && !intersects(tool.roles, roles))
    return false;
  const legacyWrites = !access.policy.deskRole && access.settings.writes && !access.settings.conversationActionsOnly;
  if (tool.mode === "review" && !(access.policy.panelActions ?? legacyWrites)) return false;
  for (const key of Object.values(tool.input)) {
    if (key === "conversation" || key === "ticket") {
      if ((key === "ticket") !== access.item.externalId.startsWith("ticket:")) return false;
      continue;
    }
    if (!access.policy.grants.includes("contacts") || !access.settings.includeContacts) return false;
    if (key === "email" && !access.settings.fields.includes("email")) return false;
    if (key === "external" && !access.settings.fields.includes("externalId")) return false;
  }
  return true;
}
export async function casePanels(deps: SupportDeps, s: Target) {
  const access = await authorizeCase(deps.db, s, "panels");
  if (!access.settings.panels.length) return [];
  const member = await supportMember(deps.db, s);
  const ps = await deps.db
    .select()
    .from(placements)
    .where(and(scoped(placements, s), eq(placements.enabled, true), inArray(placements.id, access.settings.panels)));
  const result = [];
  for (const row of ps) {
    const o = parse(config, row.configuration);
    const tools = o.tools.filter((t) => mayUse(access, member.roleIds, t));
    if (!tools.some((t) => t.name === o.entry)) continue;
    result.push({
      id: row.id,
      name: row.name,
      revision: row.revision,
      entry: o.entry,
      order: o.order,
      load: o.load,
      height: o.height,
      collapsed: o.collapsed,
      tools: tools.map((t) => ({
        name: t.name,
        label: t.label,
        mode: t.mode,
        fields: Object.values(t.input),
        appOnly: o.appOnly.includes(t.name),
      })),
    });
  }
  return result.sort((a, b) => a.order - b.order);
}

export async function resolvePanel(
  db: Executor,
  s: Target,
  panelId: string,
  action?: string,
  review = false,
  assistantId?: string | null,
) {
  const access = await authorizeCase(db, s, "panels");
  if (!access.settings.panels.includes(panelId)) throw missing();
  const [row] = await db
    .select()
    .from(placements)
    .where(and(locate(s, panelId), eq(placements.enabled, true)));
  if (!row) throw missing();
  const c = await panelConnection(db, s, row.connectorId);
  const o = parse(config, row.configuration);
  if (o.server !== endpoint(c)) throw stale();
  const { roleIds } = await supportMember(db, s);
  const tool = o.tools.find((t) => t.name === (action ?? o.entry));
  if (!tool || !mayUse(access, roleIds, tool, review)) throw missing();
  if (!review && !o.tools.some((t) => t.name === o.entry && mayUse(access, roleIds, t))) throw missing();
  await ruleAllows(db, c, tool);
  if (assistantId && !review) {
    if (
      !access.policy.grants.includes("assist") ||
      access.settings.assistantId !== assistantId ||
      !can(await supportMember(db, s), "talk_to_agents") ||
      !(await reachesAgent(db, s.orgId, assistantId, s.userId))
    )
      throw missing();
    const a = schema.agents;
    const [agent] = await db
      .select({ id: a.id })
      .from(a)
      .innerJoin(schema.organizations, eq(a.orgId, schema.organizations.id))
      .where(
        and(
          eq(a.orgId, s.orgId),
          eq(a.id, assistantId),
          eq(a.scope, "workspace"),
          eq(a.external, false),
          isNull(a.operatorHoldAt),
          isNull(a.adminHoldAt),
          isNull(schema.organizations.agentsPausedAt),
          isNull(a.archivedAt),
          isNull(a.deletedAt),
        ),
      );
    const grants = await freshGrantedKeys(db, s.orgId, assistantId);
    const name = exposedToolName(toolPrefixOfConnection(c), tool.name);
    if (
      !agent ||
      !isAllowed(
        toolAccess(grants, {
          name,
          connectionId: c.id,
          scope: customScope(c.id, tool.mode === "read" ? "read" : "write"),
        }),
      )
    )
      throw missing();
  }
  const url = new URL(c.serverUrl);
  const binding: InstallationContextV1 = {
    version: 1,
    orgId: s.orgId,
    installationId: row.id,
    connectionId: c.id,
    resource: canonicalJson([s.connectionId, s.externalId, s.version]),
    audience: url.origin,
    revision: hash(
      canonicalJson([row.revision, access.installation.revision, o.server, o.spec, c.updatedAt.toISOString()]),
    ),
  };
  return { access, row, tool, c, o, binding };
}
type Frame = Awaited<ReturnType<typeof resolvePanel>>;
export const revalidate = async (db: Executor, s: Target, ctx: Frame, assistantId?: string | null) => {
  const fresh = await resolvePanel(db, s, ctx.row.id, ctx.tool.name, false, assistantId);
  if (!sameInstallation(ctx.binding, fresh.binding)) throw stale();
};
export async function mappedPanelInput(deps: SupportDeps, s: Target, ctx: Frame, signal?: AbortSignal) {
  const { api, result } = await activeSubject(deps, s, 1, signal);
  const requested = Object.values(ctx.tool.input);
  const ids = result.contacts;
  const values: Partial<Record<(typeof requested)[number], string | null>> = { [result.kind]: result.externalId };
  if (requested.some((k) => k === "contact" || k === "external" || k === "email")) {
    const key = ids[0];
    if (!key || ids.length !== 1)
      throw new ValidationError("No unique contact is linked to this case.", "invalid_request", {
        issue: ids.length > 1 ? "panelMultiple" : "panelNoContact",
      });
    values.contact = key;
    if (requested.includes("external") || requested.includes("email")) {
      const raw = await api("/contacts/" + targetId(key), { signal });
      const info = contact(raw, ctx.access.settings);
      if (info.externalId !== key) throw stale();
      values.email = info.email;
      values.external = info.external;
    }
  }
  const args: Record<string, string> = {};
  for (const [k, source] of Object.entries(ctx.tool.input)) {
    const value = values[source];
    if (!value?.trim())
      throw new ValidationError("No match for the approved field.", "invalid_request", {
        issue: source === "external" ? "panelNoId" : source === "email" ? "panelNoEmail" : "panelNoContact",
      });
    args[k] = value;
  }
  await revalidate(deps.db, s, ctx);
  return args;
}
// No identity from the view enters the assertion. Servers requiring signed delegation must
// be configured for their exact HTTPS host. Public read-only examples can run unsigned.
export function panelMeta(
  deps: SupportDeps,
  s: Target,
  ctx: Frame,
  input: unknown,
  decision?: { id: string; reviewerId: string; action: PanelAction },
) {
  const url = new URL(ctx.c.serverUrl);
  const secret = deps.callerIdentity?.get(url.host);
  if (!secret) {
    if (decision) throw missing();
    return undefined;
  }
  const iat = Math.floor(Date.now() / 1000);
  return {
    [CALLER_META_KEY]: signJwtHs256(
      {
        iss: new URL(deps.publicUrl).origin,
        aud: url.host,
        sub: s.userId,
        org: s.orgId,
        service: ctx.c.id,
        panel: ctx.row.id,
        case: ctx.binding.resource,
        revision: ctx.binding.revision,
        tool: ctx.tool.name,
        request: hash(canonicalJson(input)),
        ...(decision
          ? {
              approval: decision.id,
              reviewer: decision.reviewerId,
              agent: decision.action.assistantId,
            }
          : {}),
        iat,
        exp: iat + 60,
        jti: crypto.randomUUID(),
      },
      secret,
    ),
  };
}
export function display(ctx: Frame): PanelInstallation {
  return {
    ...ctx.binding,
    entry: ctx.o.entry,
    resourceUri: ctx.o.resourceUri,
    tools: ctx.o.tools.map((t) => t.name),
    fields: ctx.o.fields,
    allowText: ctx.o.allowText,
  };
}

export async function readPanel(
  deps: SupportDeps,
  s: Target,
  panelId: string,
  revision: number,
  tool?: string,
  signal?: AbortSignal,
) {
  const ctx = await resolvePanel(deps.db, s, panelId, tool);
  if (ctx.row.revision !== revision || ctx.tool.mode !== "read") throw stale();
  const input = await mappedPanelInput(deps, s, ctx, signal);
  return withPanel(deps, ctx.c, signal, async (session, catalog) => {
    const spec = checked(catalog, ctx.tool, ctx.o.resourceUri, ctx.o.spec[ctx.tool.name]);
    if (!session.panel || !ctx.o.spec[ctx.tool.name] || validateJson(spec.inputSchema, input).length) throw stale();
    if (!tool && spec.ui?.resourceUri !== ctx.o.resourceUri) throw stale();
    await revalidate(deps.db, s, ctx);
    let html: string | undefined;
    if (!tool) {
      try {
        html = await session.panel.read(ctx.o.resourceUri);
      } catch (e) {
        // No HTML for resource policies we cannot satisfy. Authentication,
        // transport and integrity errors must still stop the read.
        if (!(e instanceof UnsupportedPanelDisplay)) throw e;
      }
    }
    signal?.throwIfAborted();
    await revalidate(deps.db, s, ctx);
    const response = await session.callTool(ctx.tool.name, input, panelMeta(deps, s, ctx, input));
    signal?.throwIfAborted();
    await revalidate(deps.db, s, ctx);
    // Never forward arbitrary remote errors or reveal whether a particular person exists.
    if (response.isError)
      throw new ValidationError("Panel read unavailable.", "invalid_request", { issue: "panelDeclined" });
    const result = projectPanel(display(ctx), response);
    if (JSON.stringify(result).length > 262144) throw missing();
    await recordAudit(deps.db, {
      orgId: s.orgId,
      actor: { type: "person", id: s.userId },
      action: "support.panel_read",
      target: { type: "support_panel", id: ctx.row.id },
      details: { tool: ctx.tool.name, revision: ctx.row.revision },
    });
    return { html, result, input, entry: ctx.o.entry };
  });
}
