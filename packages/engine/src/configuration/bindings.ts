import { and, type Executor, eq, inArray, isNull, or, schema } from "@agenteschat/db";
import { z } from "zod";
import { managesAgent } from "../audience";
import { caches } from "../cache";
import { exposedToolName } from "../connectors/catalog";
import { toolPrefixOfConnection } from "../connectors/connections";
import { customScope, type ToolAccess } from "../connectors/custom";
import { personalComputer } from "../devices";
import { machineOnline } from "../machines";
import { freshGrantedKeys, isAllowed, toolAccess } from "../tools/scopes";
import {
  activeMember,
  auditSource,
  bindings,
  type ConfigDeps,
  configEnabled,
  denied,
  managedConfigurationSource,
  type Principal,
  type Resource,
  resourcePolicy,
  resources,
  type Source,
  sources,
  stale,
  unavailable,
  validate,
} from "./access";
import {
  type Availability,
  alternatives,
  type ConfigEndpoint,
  compatibility,
  configCheck,
  configDigest,
  configId,
  type EffectiveNeeds,
  type RuntimeAccess,
  type SourceResource,
  semanticHash,
} from "./contract";
import { currentCatalog, live } from "./plan";
import { publicItem } from "./views";

const { agents, machines, connectorConnections, customTools } = schema;
export const control = z.enum(["disabled", "ask", "allow"]);
const toolChoice = z.strictObject({ mode: control, digest: configDigest, policy: resourcePolicy.optional() });
const override = z.strictObject({
  mode: control,
  policy: resourcePolicy.optional(),
  endpoint: configId.optional(),
  connectionId: z.uuid().optional(),
  machineId: z.uuid().optional(),
  external: z.boolean().optional(),
  tools: z.record(configId, toolChoice).optional(),
});
export const preferences = z.strictObject({
  inherit: z
    .array(z.enum(["skill", "instructions"]))
    .max(2)
    .default([]),
  overrides: z.record(z.uuid(), override).default({}),
});
export type Preferences = z.infer<typeof preferences>;
export type Choice = z.infer<typeof override>;
export const bindingInput = z.strictObject({ baseRevision: z.int().nonnegative(), preferences });
export type BoundAgent = typeof agents.$inferSelect;
export type Bound = { source: Source; resource: Resource; choice: Choice };
export function effective(p: Preferences, row: Resource): Choice {
  const entry = p.overrides[row.id];
  if (entry) return entry;
  return { mode: row.kind !== "mcp-server" && p.inherit.includes(row.kind) ? "allow" : "disabled" };
}
export function endpointOf(resource: Resource, choice: Choice) {
  const m = resource.spec as SourceResource;
  if (m.kind !== "mcp-server") return undefined;
  const options = alternatives(m);
  return options.find((x) => x.name === (choice.endpoint ?? (options.length === 1 ? options[0]?.name : undefined)))
    ?.endpoint;
}
export function bindingOwner(agent: BoundAgent, source: Source) {
  return source.scope === "personal"
    ? agent.ownerUserId === source.ownerUserId && (agent.scope === "personal" || agent.external)
    : agent.scope === "workspace";
}
export async function boundAgent(db: Executor, orgId: string, agentId: string) {
  if (!z.uuid().safeParse(agentId).success) throw unavailable();
  const [agent] = await db
    .select()
    .from(agents)
    .where(
      and(
        eq(agents.id, agentId),
        eq(agents.orgId, orgId),
        isNull(agents.deletedAt),
        isNull(agents.archivedAt),
        isNull(agents.adminHoldAt),
      ),
    );
  if (!agent) throw unavailable();
  return agent;
}
async function manageBinding(db: Executor, who: Principal, s: Source, agentId: string) {
  const agent = await boundAgent(db, s.orgId, agentId);
  if (!bindingOwner(agent, s)) throw unavailable();
  if (s.scope === "workspace" && !managesAgent(agent, who.userId, await activeMember(db, who))) throw denied();
  return agent;
}
export async function machineFor(db: Executor, agent: BoundAgent, machineId = agent.machineId) {
  if (!machineId || agent.external || agent.machineId !== machineId) return null;
  const [row] = await db
    .select()
    .from(machines)
    .where(and(eq(machines.orgId, agent.orgId), eq(machines.id, machineId), isNull(machines.deletedAt)));
  // A different user's connected computer is never eligible for a personal resource.
  if (!row || row.paused || !personalComputer(row) || row.movedToMachineId || row.pairedByUserId !== agent.ownerUserId)
    return null;
  return row;
}
export function machineCapabilities(row: Awaited<ReturnType<typeof machineFor>>): RuntimeAccess {
  if (!row) return { local: false };
  const platform = (
    { darwin: "macos", linux: "linux", win32: "windows", macos: "macos", windows: "windows" } as Record<string, string>
  )[row.os];
  return {
    local: true,
    online: machineOnline(row),
    platform,
    cli:
      row.access?.tools.commands && row.execAllowed && row.executors.toolchains
        ? new Set(
            Object.entries(row.executors.toolchains)
              .filter(([, v]) => !!v)
              .map(([k]) => k),
          )
        : undefined,
  };
}
export async function matchingAccounts(db: Executor, s: Source, urls: string[]) {
  if (!urls.length) return [];
  return db
    .select({
      id: connectorConnections.id,
      label: connectorConnections.label,
      url: connectorConnections.serverUrl,
      connector: connectorConnections.connector,
      toolPrefix: connectorConnections.toolPrefix,
      auth: connectorConnections.authType,
      reviewed: connectorConnections.reviewedAt,
    })
    .from(connectorConnections)
    .where(
      and(
        eq(connectorConnections.orgId, s.orgId),
        s.ownerUserId ? eq(connectorConnections.ownerUserId, s.ownerUserId) : isNull(connectorConnections.ownerUserId),
        isNull(connectorConnections.revokedAt),
        eq(connectorConnections.status, "active"),
        inArray(
          connectorConnections.serverUrl,
          urls.map((url) => new URL(url).href),
        ),
      ),
    );
}
type Account = Awaited<ReturnType<typeof matchingAccounts>>[number];
function matches(a: Account, endpoint: ConfigEndpoint) {
  if (endpoint.transport !== "streamable-http" || a.url !== new URL(endpoint.url).href) return false;
  const auth = endpoint.authentication;
  return auth.type === "oauth" ? a.auth === "oauth" : auth.type === "none" ? a.auth === "none" : a.auth === "api_key";
}
async function storedPreferences(db: Executor, s: Source, agentId: string) {
  const [saved] = await db
    .select()
    .from(bindings)
    .where(and(eq(bindings.orgId, s.orgId), eq(bindings.sourceId, s.id), eq(bindings.agentId, agentId)));
  return preferences.parse(saved?.preferences ?? {});
}
/** Invalidate obsolete approvals only after a complete listing. A disconnect or timeout
 * says nothing about the definitions. Never overwrite a newer decision while discovery runs. */
export async function reconcileLocalTools(
  deps: ConfigDeps,
  agent: BoundAgent,
  item: Bound,
  definitions: { name: string; digest: string }[],
  actor: Principal | null,
) {
  const tools = item.choice.tools;
  if (!tools || !item.source.ownerUserId || !item.choice.machineId) return;
  const obsolete = Object.entries(tools).filter(
    ([name, t]) => t.mode !== "disabled" && !definitions.some((d) => d.name === name && d.digest === t.digest),
  );
  if (!obsolete.length) return;
  await deps.db.transaction(async (tx) => {
    const s = await managedConfigurationSource(
      tx,
      actor ?? { orgId: agent.orgId, userId: item.source.ownerUserId as string },
      item.source.id,
      true,
    );
    if (!s.enabled || s.revision !== item.source.revision) return;
    const fresh = await boundAgent(tx, agent.orgId, agent.id);
    if (!bindingOwner(fresh, s) || fresh.machineId !== item.choice.machineId) return;
    const p = await storedPreferences(tx, s, agent.id);
    const choice = p.overrides[item.resource.id];
    if (!choice?.tools || semanticHash(choice) !== semanticHash(item.choice)) return;
    for (const [key, t] of obsolete) choice.tools[key] = { ...t, mode: "disabled" };
    await tx
      .update(bindings)
      .set({ preferences: p })
      .where(and(eq(bindings.orgId, s.orgId), eq(bindings.sourceId, s.id), eq(bindings.agentId, agent.id)));
    await auditSource(tx, s, actor, "tools_invalidated", {
      agentId: agent.id,
      resource: item.resource.id,
      count: obsolete.length,
    });
  });
}
export async function setConfigurationBinding(
  deps: ConfigDeps,
  who: Principal,
  id: string,
  agentId: string,
  raw: unknown,
) {
  configEnabled(deps);
  const { baseRevision, preferences: p } = validate(bindingInput, raw);
  const result = await deps.db.transaction(async (tx) => {
    const s = await managedConfigurationSource(tx, who, id, true);
    if (s.revision !== baseRevision) throw stale();
    const agent = await manageBinding(tx, who, s, agentId);
    const all = await currentCatalog(tx, s);
    const byId = new Map(all.map((r) => [r.id, r]));
    const machine = await machineFor(tx, agent);
    for (const [rid, option] of Object.entries(p.overrides)) {
      const row = byId.get(rid);
      if (!row) throw unavailable();
      if (option.mode === "disabled") {
        p.overrides[rid] = { mode: "disabled" };
        continue;
      }
      if (row.retiredAt) throw unavailable();
      if (option.external && (!agent.external || row.kind === "mcp-server")) throw denied();
      if (row.kind !== "mcp-server") {
        configCheck(
          !option.machineId && !option.endpoint && !option.connectionId && !option.tools,
          "Only servers select endpoints.",
        );
        continue;
      }
      if (agent.external) throw denied();
      const endpoint = endpointOf(row, option);
      configCheck(endpoint, "Select a single approved endpoint.");
      if (endpoint.transport === "stdio") {
        if (s.scope !== "personal" || !machine || machine.id !== option.machineId || option.connectionId)
          throw denied();
      } else {
        const accounts = await matchingAccounts(tx, s, [endpoint.url]);
        if (option.machineId || !accounts.some((a) => a.id === option.connectionId && matches(a, endpoint)))
          throw denied();
      }
    }
    // A workspace binding belongs to the agent. A change by another manager must replace the earlier
    // one, not produce two different effective policies for the same source.
    await tx.delete(bindings).where(and(eq(bindings.sourceId, id), eq(bindings.agentId, agentId)));
    await tx.insert(bindings).values({ orgId: s.orgId, sourceId: s.id, agentId, userId: who.userId, preferences: p });
    await auditSource(tx, s, who, "access_changed", { agentId, overrides: Object.keys(p.overrides).length });
    return { preferences: p };
  });
  caches.contextPresence.delete(bindingPresenceKey(who.orgId, agentId));
  return result;
}
export const bindingPresenceKey = (orgId: string, agentId: string) => `${orgId}:configuration:${agentId}`;
export async function boundResources(db: Executor, agent: BoundAgent): Promise<Bound[]> {
  if (process.env.EDUCUP_CONFIGURATION_SOURCES === "off") return [];
  const rows = await db
    .select({ source: sources, resource: resources, prefs: bindings.preferences })
    .from(bindings)
    .innerJoin(sources, eq(bindings.sourceId, sources.id))
    .innerJoin(resources, eq(resources.sourceId, sources.id))
    .where(
      and(
        eq(bindings.orgId, agent.orgId),
        eq(bindings.agentId, agent.id),
        eq(sources.orgId, agent.orgId),
        eq(sources.enabled, true),
        isNull(sources.disconnectedAt),
        isNull(resources.retiredAt),
        eq(resources.orgId, agent.orgId),
        or(eq(sources.scope, "workspace"), agent.ownerUserId ? eq(sources.ownerUserId, agent.ownerUserId) : undefined),
      ),
    )
    .orderBy(sources.createdAt, resources.externalId);
  const parsed = new Map<string, Preferences>();
  const result: Bound[] = [];
  for (const { source, resource, prefs } of rows) {
    if (!bindingOwner(agent, source)) continue;
    let p = parsed.get(source.id);
    if (!p) {
      p = preferences.parse(prefs);
      parsed.set(source.id, p);
    }
    const choice = effective(p, resource);
    if (choice.mode !== "disabled" && (!agent.external || choice.external)) result.push({ source, resource, choice });
  }
  return result;
}
export async function liveCapabilities(
  db: Executor,
  agent: BoundAgent,
  items: Bound[],
  granted?: ReadonlySet<string>,
  selected?: string | null,
) {
  const machine = await machineFor(db, agent, selected === undefined ? agent.machineId : selected);
  const cap = machineCapabilities(machine);
  const identities = new Set<string>();
  const tools = new Set<string>();
  const statuses = new Map<string, Availability>();
  for (const { source, resource, choice } of items) {
    if (resource.kind !== "mcp-server" || choice.mode === "disabled" || !source.enabled) continue;
    const endpoint = endpointOf(resource, choice);
    let status: Availability = "authentication-required";
    if (!endpoint || agent.external) status = "restricted";
    else if (endpoint.transport === "stdio") {
      if (!machine || machine.id !== choice.machineId || source.scope !== "personal") status = "restricted";
      else if (!cap.online) status = "offline";
      else if (!endpoint.platforms.some((p) => p === cap.platform)) status = "incompatible";
      else if (!machine.access?.tools.commands || !machine.execAllowed) status = "restricted";
      else
        status = Object.values(choice.tools ?? {}).some((t) => t.mode !== "disabled")
          ? "available"
          : "approval-required";
    } else if (choice.connectionId) {
      const conn = (await matchingAccounts(db, source, [endpoint.url])).find(
        (a) => a.id === choice.connectionId && matches(a, endpoint),
      );
      if (conn) {
        const keys = await freshGrantedKeys(db, agent.orgId, agent.id);
        const exposed = (name: string) => exposedToolName(toolPrefixOfConnection(conn), name);
        const current = await db
          .select({ name: customTools.name, access: customTools.access })
          .from(customTools)
          .where(
            and(
              eq(customTools.orgId, agent.orgId),
              eq(customTools.connectionId, conn.id),
              isNull(customTools.removedAt),
            ),
          );
        const approved = current.filter((t) => t.access && ["read", "write", "approval"].includes(t.access));
        const allowed = approved.filter((t) => {
          const name = exposed(t.name);
          return (
            isAllowed(
              toolAccess(keys, { name, connectionId: conn.id, scope: customScope(conn.id, t.access as ToolAccess) }),
            ) &&
            (!granted || granted.has(name))
          );
        });
        if (!conn.reviewed || !approved.length) status = "approval-required";
        else if (!allowed.length) status = "restricted";
        else {
          status = "available";
          for (const t of allowed) {
            tools.add(exposed(t.name));
            tools.add(t.name);
            tools.add(resource.externalId + "." + t.name);
          }
        }
      }
    }
    if (status === "available" && endpoint?.transport === "stdio") {
      for (const [name, entry] of Object.entries(choice.tools ?? {}))
        if (entry.mode !== "disabled") {
          tools.add(name);
          tools.add(resource.externalId + "." + name);
        }
    }
    statuses.set(resource.id, status);
    if (status === "available") identities.add(resource.externalId);
  }
  return { capabilities: { ...cap, mcp: identities, tools }, statuses, machine };
}
export function availability(
  item: Bound,
  verified: Awaited<ReturnType<typeof liveCapabilities>>,
  askRead = false,
): Availability {
  const { choice, resource, source } = item;
  if (!source.enabled || choice.mode === "disabled") return "disabled";
  if (resource.kind === "mcp-server") return verified.statuses.get(resource.id) ?? "restricted";
  const status = compatibility(resource.requirements as EffectiveNeeds, verified.capabilities);
  return status === "available" && choice.mode === "ask" && !askRead ? "approval-required" : status;
}
export async function getConfigurationBinding(deps: ConfigDeps, who: Principal, id: string, agentId: string) {
  const source = await managedConfigurationSource(deps.db, who, id);
  const agent = await manageBinding(deps.db, who, source, agentId);
  const prefs = await storedPreferences(deps.db, source, agentId);
  const catalog = live(await currentCatalog(deps.db, source));
  const items = catalog.map((resource) => ({ source, resource, choice: effective(prefs, resource) }));
  const { machine, ...verified } = await liveCapabilities(deps.db, agent, items);
  const cli = await (await import("./local")).probeCommands(deps.db, agent, items, deps.hub).catch(() => undefined);
  if (cli) verified.capabilities.cli = cli;
  const urls = catalog.flatMap((r) => {
    const spec = r.spec as SourceResource;
    return spec.kind === "mcp-server"
      ? alternatives(spec).flatMap((c) => (c.endpoint.transport === "streamable-http" ? [c.endpoint.url] : []))
      : [];
  });
  const accounts = await matchingAccounts(deps.db, source, urls);
  deps.observe?.({
    unavailable: items.filter(
      (item) => item.choice.mode !== "disabled" && availability(item, { machine, ...verified }) !== "available",
    ).length,
  });
  return {
    preferences: prefs,
    revision: source.revision,
    external: agent.external,
    machine: machine ? { id: machine.id, name: machine.name, online: machineOnline(machine) } : null,
    resources: items.map((item) => {
      const spec = item.resource.spec as SourceResource;
      return {
        ...publicItem(item.resource),
        mode: item.choice.mode,
        availability:
          agent.external && !item.choice.external ? "restricted" : availability(item, { machine, ...verified }),
        endpoints:
          spec.kind === "mcp-server"
            ? alternatives(spec).map(({ name, endpoint }) => ({
                name,
                endpoint,
                accounts: accounts.filter((a) => matches(a, endpoint)).map((a) => ({ id: a.id, label: a.label })),
              }))
            : [],
      };
    }),
  };
}

/** Do not use the general agent directory here. The list only contains agents the viewer may
 * actually manage in this source's scope. */
export async function configurationAgents(deps: ConfigDeps, who: Principal, id: string) {
  const s = await managedConfigurationSource(deps.db, who, id);
  const membership = await activeMember(deps.db, who);
  const rows = await deps.db
    .select()
    .from(agents)
    .where(
      and(
        eq(agents.orgId, who.orgId),
        s.scope === "personal" ? eq(agents.ownerUserId, who.userId) : eq(agents.scope, "workspace"),
        isNull(agents.deletedAt),
        isNull(agents.adminHoldAt),
        isNull(agents.archivedAt),
      ),
    )
    .orderBy(agents.name);
  return {
    items: rows
      .filter((a) => bindingOwner(a, s) && (s.scope === "personal" || managesAgent(a, who.userId, membership)))
      .map((a) => ({
        id: a.id,
        name: a.name,
        handle: a.handle,
        external: a.external,
      })),
  };
}
