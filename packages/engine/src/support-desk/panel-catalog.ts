import { and, asc, type Executor, eq, isNull, like, schema, sql } from "@agenteschat/db";
import { z } from "zod";
import { recordAudit } from "../audit";
import { withConnectionHeaders } from "../connectors/connections";
import { isCustom } from "../connectors/custom";
import { connectPanelOverHttp, type McpSession, type McpTool } from "../connectors/mcp";
import { activeService } from "../connectors/transport";
import { ValidationError } from "../errors";
import { canonicalJson } from "../tools/json-schema";
import {
  type Actor,
  accountKey,
  hash,
  id,
  installation,
  missing,
  parse,
  requireDeskManager,
  type SupportDeps,
  scoped,
  short,
  stale,
} from "./policy";
import { object } from "./provider";

const { connectorConnections: c, customTools: toolRules } = schema;
export const placements = schema.supportPanels;
const name = z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/);
const column = z
  .string()
  .regex(/^[a-zA-Z_][a-zA-Z0-9_.-]{0,127}$/)
  .refine((v) => !["__proto__", "prototype", "constructor"].includes(v));
const bindingField = z.enum(["conversation", "ticket", "contact", "external", "email"]);
const toolGrant = z.strictObject({
  name,
  label: short.optional(),
  mode: z.enum(["read", "review"]),
  input: z.record(column, bindingField).refine((v) => Object.keys(v).length > 0 && Object.keys(v).length <= 6),
  roles: z.array(id).max(100).default([]),
  // An operation always requires a different authorized person. A blank list disables it.
  reviewers: z.array(id).max(100).default([]),
});
const options = z.strictObject({
  entry: name,
  tools: z.array(toolGrant).min(1).max(100),
  fields: z.array(column).max(80),
  allowText: z.boolean().default(false),
  order: z.number().int().min(0).max(5000).default(100),
  height: z.number().int().min(140).max(1200).default(320),
  load: z.enum(["manual", "onOpen"]).default("manual"),
  collapsed: z.boolean().default(false),
  location: z.literal("support.conversation.sidebar").default("support.conversation.sidebar"),
});
export const config = options.extend({
  resourceUri: z
    .string()
    .max(2048)
    .regex(/^ui:\/\/[^\s]+$/),
  server: z.string().min(1),
  spec: z.record(name, z.string().length(64)),
  appOnly: z.array(name).default([]),
});
export type Placement = z.infer<typeof config>;
export type ToolGrant = Placement["tools"][number];
const update = z.strictObject({
  id: z.uuid().optional(),
  revision: z.number().int().min(0),
  connectorId: z.uuid(),
  name: short,
  enabled: z.boolean(),
  options,
});
export const locate = (s: Actor, panelId: string) => and(scoped(placements, s), eq(placements.id, panelId));
const service = (s: Actor) =>
  and(
    activeService(s.orgId),
    eq(c.status, "active"),
    isNull(c.ownerUserId),
    isNull(c.composioAccountId),
    like(c.serverUrl, "https://%"),
    like(c.connector, "custom:%"),
  );
export async function panelConnection(db: Executor, s: Actor, connectorId: string) {
  const [item] = await db
    .select()
    .from(c)
    .where(and(service(s), eq(c.id, connectorId)));
  if (!item || !isCustom(item)) throw missing();
  const url = new URL(item.serverUrl);
  if (url.protocol !== "https:" || url.username || url.password) throw missing();
  return item;
}
type Connection = Awaited<ReturnType<typeof panelConnection>>;
export const endpoint = (c: Connection) =>
  hash(canonicalJson([c.id, c.connector, c.serverUrl, c.authType, c.resource]));
// A panel grant can restrict a connector further. It cannot restore a disabled, removed or sensitive read.
export async function ruleAllows(db: Executor, c: Connection, t: ToolGrant) {
  const [row] = await db
    .select({ access: toolRules.access, removedAt: toolRules.removedAt, sensitive: toolRules.sensitive })
    .from(toolRules)
    .where(and(eq(toolRules.orgId, c.orgId), eq(toolRules.connectionId, c.id), eq(toolRules.name, t.name)));
  if (
    row &&
    (row.removedAt ||
      row.access === "off" ||
      (t.mode === "read" && (row.sensitive || (row.access && row.access !== "read"))))
  )
    throw missing();
}
export async function withPanel<T>(
  deps: SupportDeps,
  c: Connection,
  signal: AbortSignal | undefined,
  run: (session: McpSession, catalog: McpTool[]) => Promise<T>,
) {
  const timeout = AbortSignal.timeout(30000);
  const request = signal ? AbortSignal.any([signal, timeout]) : timeout;
  return withConnectionHeaders(deps, c, async (headers) => {
    request.throwIfAborted();
    const session = await (deps.panelConnect ?? connectPanelOverHttp)(c, headers, request);
    try {
      if (!session.panel) throw missing();
      const list = await session.panel.list();
      if (list.length > 5000) throw missing();
      request.throwIfAborted();
      return await run(session, list);
    } finally {
      await session.close();
    }
  });
}
const visible = (tool: McpTool) => tool.ui === undefined || tool.ui?.app === true;
const read = (tool: McpTool) => tool.readOnlyHint === true && !tool.destructiveHint;
const signature = (tool: McpTool) =>
  hash(
    canonicalJson({
      name: tool.name,
      input: tool.inputSchema,
      visibility: tool.ui ?? null,
      read: read(tool),
      destructive: tool.destructiveHint ?? false,
    }),
  );
export function checked(catalog: McpTool[], grant: ToolGrant, uri: string, approvedSignature?: string) {
  const found = catalog.filter((t) => t.name === grant.name);
  const t = found[0];
  if (
    !t ||
    found.length !== 1 ||
    !visible(t) ||
    (t.ui?.resourceUri && t.ui.resourceUri !== uri) ||
    (grant.mode === "read" && !read(t)) ||
    (approvedSignature !== undefined && signature(t) !== approvedSignature)
  )
    throw stale();
  // No free-form values or implicit subjects from the view. Only declared properties may receive mapped IDs.
  const fields = object(t.inputSchema.properties);
  if (
    Object.keys(grant.input).some((key) => !Object.hasOwn(fields, key)) ||
    (Array.isArray(t.inputSchema.required) &&
      t.inputSchema.required.some((k) => typeof k !== "string" || !Object.hasOwn(grant.input, k)))
  )
    throw stale();
  return t;
}
export async function panelCatalog(deps: SupportDeps, s: Actor, connectorId?: string, signal?: AbortSignal) {
  await requireDeskManager(deps.db, s);
  await installation(deps.db, s);
  if (connectorId) {
    const c = await panelConnection(deps.db, s, connectorId);
    const tools = await withPanel(deps, c, signal, async (_, list) =>
      list.map((t) => ({
        name: t.name,
        label: t.description?.slice(0, 400) ?? "",
        uri: t.ui?.resourceUri ?? null,
        read: read(t),
        app: visible(t),
        model: t.ui === undefined || t.ui?.model === true,
        fields: Object.keys(object(t.inputSchema.properties)).slice(0, 100),
        required: Array.isArray(t.inputSchema.required)
          ? t.inputSchema.required.filter((v) => typeof v === "string").slice(0, 100)
          : [],
      })),
    );
    await requireDeskManager(deps.db, s);
    if (endpoint(c) !== endpoint(await panelConnection(deps.db, s, connectorId))) throw stale();
    return { tools };
  }
  const sources = await deps.db.select({ id: c.id, name: c.label }).from(c).where(service(s)).orderBy(asc(c.label));
  const installed = await deps.db.select().from(placements).where(scoped(placements, s));
  return {
    sources,
    installed: installed.map((p) => ({
      id: p.id,
      name: p.name,
      enabled: p.enabled,
      revision: p.revision,
      connectorId: p.connectorId,
      options: parse(options.strip(), p.configuration),
    })),
  };
}
export async function configurePanels(deps: SupportDeps, s: Actor, raw: unknown, signal?: AbortSignal) {
  const items = parse(z.array(update).min(1).max(20), raw);
  await requireDeskManager(deps.db, s);
  const account = await installation(deps.db, s);
  const grouped = new Map<string, { server: string; list: McpTool[] }>();
  for (const key of new Set(items.map((v) => v.connectorId))) {
    const c = await panelConnection(deps.db, s, key);
    const list = await withPanel(deps, c, signal, async (_, list) => list);
    grouped.set(key, { server: endpoint(c), list });
  }
  return deps.db.transaction(async (tx) => {
    await requireDeskManager(tx, s);
    if ((await installation(tx, s, true)).revision !== account.revision) throw stale();
    const changed = [];
    for (const patch of items) {
      const c = await panelConnection(tx, s, patch.connectorId);
      const catalog = grouped.get(c.id);
      if (!catalog || catalog.server !== endpoint(c)) throw stale();
      const opts = patch.options;
      const entry = opts.tools.find((t) => t.name === opts.entry);
      const uri = catalog.list.find((t) => t.name === opts.entry)?.ui?.resourceUri;
      if (!uri || entry?.mode !== "read" || new Set(opts.tools.map((t) => t.name)).size !== opts.tools.length)
        throw new ValidationError("Select one read-only entry and unique authorized tools.");
      const spec: Record<string, string> = {};
      const appOnly: string[] = [];
      for (const tool of opts.tools) {
        await ruleAllows(tx, c, tool);
        if (tool.mode === "review" && !tool.reviewers.length) throw new ValidationError("Select reviewer roles.");
        const live = checked(catalog.list, tool, uri);
        if (!name.safeParse(tool.name).success || ["__proto__", "constructor", "prototype"].includes(tool.name))
          throw missing();
        spec[tool.name] = signature(live);
        if (live.ui && !live.ui.model) appOnly.push(tool.name);
      }
      const configuration = parse(config, { ...opts, resourceUri: uri, server: catalog.server, spec, appOnly });
      const fields = { name: patch.name, enabled: patch.enabled, connectorId: c.id, configuration };
      if (Boolean(patch.id) !== Boolean(patch.revision)) throw stale();
      const [row] = patch.id
        ? await tx
            .update(placements)
            .set({ ...fields, revision: sql`${placements.revision}+1`, updatedAt: new Date() })
            .where(and(locate(s, patch.id), eq(placements.revision, patch.revision)))
            .returning()
        : await tx
            .insert(placements)
            .values({ ...fields, ...accountKey(s) })
            .returning();
      if (!row) throw stale();
      changed.push({ id: row.id, revision: row.revision });
      await recordAudit(tx, {
        orgId: s.orgId,
        actor: { type: "person", id: s.userId },
        action: "support.panel_configured",
        target: { type: "support_panel", id: row.id },
        details: { revision: row.revision, enabled: row.enabled, connectorId: c.id },
      });
    }
    return { changed };
  });
}
