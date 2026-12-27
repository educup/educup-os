import {
  CONFIGURATION_PROTOCOL,
  type ConfigurationCommand,
  type ConfigurationReply,
} from "@agenteschat/adapters/machine-protocol";
import type { Executor } from "@agenteschat/db";
import { z } from "zod";
import type { MachineCaller } from "../machine-hub";
import { fencedSend } from "../personal-agents/computer";
import { machineScope } from "../right-hand-seats";
import { SANDBOX_SCOPE } from "../sandbox-scope";
import { freshGrantedKeys, isAllowed, toolAccess } from "../tools/scopes";
import type { ToolContext, ToolDefinition, ToolSource } from "../tools/types";
import { type ConfigDeps, configEnabled, denied, type Principal, sourceFor, unavailable, validate } from "./access";
import {
  type Bound,
  type BoundAgent,
  boundAgent,
  boundResources,
  endpointOf,
  machineCapabilities,
  machineFor,
} from "./bindings";
import { ConfigError, type ConfigRequirements, configDigest, configId, type EffectiveNeeds } from "./contract";
import { authorized, consume } from "./runtime";

export type LocalTool = NonNullable<ConfigurationReply["tools"]>[number];
const eligible = (machine: Awaited<ReturnType<typeof machineFor>>) =>
  (machine?.protocol ?? 0) >= CONFIGURATION_PROTOCOL &&
  machineCapabilities(machine).online &&
  machine?.access?.tools.commands &&
  machine.execAllowed;
async function personalHub(hub: MachineCaller | undefined, agent: BoundAgent, id: string) {
  if (!hub || agent.external || agent.scope !== "personal" || agent.machineId !== id) throw denied();
  const status = await hub.status(id);
  if (
    !status ||
    status.id !== id ||
    status.orgId !== agent.orgId ||
    !status.online ||
    status.pairedByUserId !== agent.ownerUserId ||
    !status.execAllowed ||
    (status.protocol ?? 0) < CONFIGURATION_PROTOCOL
  )
    throw new ConfigError("offline", "Connect the selected personal computer and update the runner.", 409);
  return hub;
}
export async function probeCommands(
  db: Executor,
  agent: BoundAgent,
  items: Bound[],
  hub?: MachineCaller,
  selected?: string | null,
) {
  if (!hub || !items.length || agent.scope !== "personal" || agent.external) return undefined;
  const wanted = new Set<string>();
  const add = (r: ConfigRequirements) => {
    for (const key of r.cli ?? []) wanted.add(key);
  };
  for (const { resource, source, choice } of items) {
    if (source.scope !== "personal" || choice.mode === "disabled" || resource.kind === "mcp-server") continue;
    const req = (resource.requirements as EffectiveNeeds).requires;
    add(req);
    for (const alt of req.anyOf ?? []) add(alt);
  }
  if (!wanted.size) return undefined;
  const machine = await machineFor(db, agent, selected === undefined ? agent.machineId : selected);
  if (!machine || !eligible(machine)) return undefined;
  const caller = await personalHub(hub, agent, machine.id);
  const result = await caller.call<"configuration.mcp">(
    machine.id,
    {
      op: "configuration.mcp",
      agent: { id: agent.id, handle: agent.handle },
      request: { action: "check", commands: [...wanted].slice(0, 128) },
    },
    { timeoutMs: 5000 },
  );
  return new Set(result.commands?.filter((name) => wanted.has(name)));
}
function serverFor(item: Bound) {
  const endpoint = endpointOf(item.resource, item.choice);
  if (!endpoint || endpoint.transport !== "stdio" || !item.choice.machineId || item.source.scope !== "personal")
    throw denied();
  const { command, platforms, args, environment } = endpoint;
  return { command, platforms, args, environment };
}
async function localSend(
  deps: ConfigDeps,
  item: Bound,
  agent: BoundAgent,
  request: ConfigurationCommand,
  ctx?: ToolContext,
) {
  const id = item.choice.machineId;
  const machine = await machineFor(deps.db, agent);
  if (
    !id ||
    !machine ||
    machine.id !== id ||
    !eligible(machine) ||
    !serverFor(item).platforms.some((p) => p === machineCapabilities(machine).platform)
  )
    throw new ConfigError("incompatible", "Select a compatible personal computer with commands enabled.", 409);
  const hub = await personalHub(deps.hub, agent, id);
  const scope = ctx ? await machineScope(hub, ctx, id) : { id: agent.id, handle: agent.handle };
  const send = () =>
    hub.call<"configuration.mcp">(
      id,
      { op: "configuration.mcp", agent: scope, request },
      { signal: ctx?.signal, timeoutMs: 30000 },
    );
  return ctx ? fencedSend(deps.db, ctx, id, send) : send();
}
/** Only the signed-in owner can start discovery, after explicitly selecting an approved endpoint
 * and personal machine. Neither an upload nor an external agent can start the command. */
export async function discoverConfigurationTools(
  deps: ConfigDeps,
  who: Principal,
  id: string,
  agentId: string,
  resourceId: string,
) {
  configEnabled(deps);
  const s = await sourceFor(deps.db, who, id);
  const agent = await boundAgent(deps.db, who.orgId, agentId);
  if (s.ownerUserId !== who.userId || agent.ownerUserId !== who.userId || agent.scope !== "personal" || agent.external)
    throw denied();
  const item = (await boundResources(deps.db, agent)).find((x) => x.source.id === id && x.resource.id === resourceId);
  if (!item) throw unavailable();
  const { tools = [] } = await localSend(deps, item, agent, { action: "list", server: serverFor(item) });
  return {
    tools: tools.map((t) => ({
      ...t,
      mode: item.choice.tools?.[t.name]?.digest === t.digest ? item.choice.tools[t.name]?.mode : "disabled",
    })),
  };
}
const invoke = z.strictObject({
  resource: z.uuid(),
  tool: configId,
  digest: configDigest,
  arguments: z.record(z.string(), z.unknown()),
});
const names = ["use_configuration_tool", "ask_configuration_tool"] as const;
const needsReview = (item: Bound, name: string) =>
  item.choice.mode === "ask" || item.choice.tools?.[name]?.mode === "ask";
export function createConfigurationToolSource(deps: ConfigDeps): ToolSource {
  return {
    name: "configuration",
    mayList: (n) => names.some((x) => x === n),
    async tools(ctx) {
      if (!ctx.runId || !deps.hub) return [];
      const items = await authorized(deps, ctx, { kind: "mcp-server" }).catch(() => []);
      const available = items.filter((a) => a.item.choice.machineId && !a.item.choice.connectionId);
      if (!available.length) return [];
      const granted = await freshGrantedKeys(deps.db, ctx.orgId, ctx.agentId);
      if (!isAllowed(toolAccess(granted, { name: "run_code", scope: SANDBOX_SCOPE }))) return [];
      const calls = available.flatMap(({ item }) =>
        Object.entries(item.choice.tools ?? {})
          .filter(([, t]) => t.mode !== "disabled")
          .map(([tool, t]) => ({
            resource: item.resource.id,
            service: item.resource.name,
            tool,
            digest: t.digest,
            ask: needsReview(item, tool),
          })),
      );
      const definitions: ToolDefinition[] = [];
      for (const name of names) {
        const asks = name === names[1];
        const allowed = calls.filter((call) => call.ask === asks);
        if (!allowed.length) continue;
        definitions.push({
          name,
          scope: SANDBOX_SCOPE,
          needs: { name: "run_code", scope: SANDBOX_SCOPE },
          sensitive: asks,
          setToAsk: asks,
          description:
            "Invoke a reviewed local MCP tool on the chosen computer. Only these tool identities are available: " +
            JSON.stringify(allowed),
          inputSchema: {
            type: "object",
            properties: {
              resource: { type: "string" },
              tool: { type: "string" },
              digest: { type: "string" },
              arguments: { type: "object" },
            },
            required: ["resource", "tool", "digest", "arguments"],
            additionalProperties: false,
          },
          async execute(input, current) {
            const call = validate(invoke, input);
            const match = (await authorized(deps, current, { kind: "mcp-server", tool: call.tool })).find(
              (x) => x.item.resource.id === call.resource,
            );
            const choice = match?.item.choice.tools?.[call.tool];
            if (
              !match ||
              !choice ||
              choice.mode === "disabled" ||
              choice.digest !== call.digest ||
              needsReview(match.item, call.tool) !== asks
            )
              throw unavailable();
            const currentAgent = await boundAgent(current.db, current.orgId, current.agentId);
            const server = serverFor(match.item);
            await consume(deps, match, call.tool);
            const result = await localSend(
              deps,
              match.item,
              currentAgent,
              { action: "call", server, tool: call.tool, digest: choice.digest, input: call.arguments },
              current,
            );
            return { content: result.text ?? "", isError: result.isError ?? false };
          },
        });
      }
      return definitions;
    },
  };
}
