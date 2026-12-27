import { and, type Executor, eq, isNull, schema } from "@agenteschat/db";
import { caches } from "../cache";
import { threadIsConfidential } from "../confidential";
import { anchorsOfRun } from "../personal-agents/consultation-audience";
import { audienceOfAnchors } from "../personal-agents/reach";
import { type SharingSource, sharingDestination, sharingRules } from "../personal-agents/sharing";
import { absorbPrivate, sourceCall } from "../personal-agents/sharing-origin";
import { SANDBOX_SCOPE } from "../sandbox-scope";
import { markSkillsRead, ownerSkillsFit } from "../skills";
import { freshGrantedKeys, isAllowed, toolAccess } from "../tools/scopes";
import { vaultPersonOfRun } from "../vault/access";
import {
  activeMember,
  bindings,
  type ConfigDeps,
  objects,
  type ResourcePolicy,
  resourcePolicy,
  unavailable,
} from "./access";
import { availability, type Bound, bindingPresenceKey, boundAgent, boundResources, liveCapabilities } from "./bindings";
import { type ConfigPackage, packageContents, readPackage, semanticHash } from "./contract";
import type { LocalTool } from "./local";
import { readObject } from "./uploads";

export type Invocation = { orgId: string; agentId: string; runId: string; machineId?: string | null };
export type Receipt = { id: string; sourceId: string; version: number; authorization: string; tool?: string };
const { agentRuns, messages } = schema;
const pathOf = (item: Bound, tool?: string) => [
  "configuration",
  "configuration:" + item.source.id,
  "configuration:" + item.resource.id,
  ...(tool ? ["configuration:" + item.resource.id + ":" + tool] : []),
];
const limitsOf = (item: Bound, tool?: string) =>
  [
    resourcePolicy.parse(item.source.policy),
    item.choice.policy,
    tool ? item.choice.tools?.[tool]?.policy : undefined,
  ].filter((p): p is ResourcePolicy => !!p);
function receipt(item: Bound, tool?: string): Receipt {
  return {
    id: item.resource.id,
    sourceId: item.source.id,
    version: item.resource.version,
    authorization: semanticHash({ policy: item.source.policy, choice: item.choice }),
    ...(tool ? { tool } : {}),
  };
}
export function policyForChannel(rules: ResourcePolicy[], channel: string) {
  if (rules.some((r) => r.sharing === "private" || (r.sharing === "trusted" && !r.trustedChannels.includes(channel))))
    return "private";
  return rules.some((r) => r.sharing === "ask") ? "ask" : "channel";
}
/** Called while delivery holds the run. No plan, provider response or tool result supplies this
 * receipt. A withdrawn grant, edited content or different endpoint invalidates a pending delivery. */
export async function deliveryPolicy(
  db: Executor,
  run: { orgId: string; agentId: string; channelId: string },
  owner: string,
  record: Receipt,
) {
  const agent = await boundAgent(db, run.orgId, run.agentId);
  const item = (await boundResources(db, agent)).find(
    (x) => x.resource.id === record.id && x.source.id === record.sourceId,
  );
  if (
    !item ||
    item.source.ownerUserId !== owner ||
    agent.ownerUserId !== owner ||
    item.resource.version !== record.version ||
    receipt(item, record.tool).authorization !== record.authorization
  )
    return "private";
  const all = await boundResources(db, agent);
  if (availability(item, await liveCapabilities(db, agent, all), true) !== "available") return "private";
  return policyForChannel(limitsOf(item, record.tool), run.channelId);
}
export async function readBundle(deps: ConfigDeps, item: Bound): Promise<ConfigPackage> {
  const { source, resource } = item;
  if (!resource.digest) throw unavailable();
  const [obj] = await deps.db
    .select()
    .from(objects)
    .where(
      and(
        eq(objects.orgId, source.orgId),
        eq(objects.sourceId, source.id),
        eq(objects.digest, resource.digest),
        isNull(objects.expiresAt),
      ),
    );
  if (!obj) throw unavailable();
  return readPackage(await readObject(deps, source, obj));
}
export interface Authorized {
  item: Bound;
  shared: boolean;
  run: Invocation;
  discovered?: LocalTool[];
}
export async function authorized(
  deps: ConfigDeps,
  run: Invocation,
  options: {
    kind?: "skill" | "instructions" | "mcp-server";
    name?: string;
    granted?: ReadonlySet<string>;
    tool?: string;
    askRead?: boolean;
  } = {},
): Promise<Authorized[]> {
  if (!run.runId || deps.enabled === false || process.env.EDUCUP_CONFIGURATION_SOURCES === "off") return [];
  const { db } = deps;
  const { orgId, agentId, runId } = run;
  // Cache absence only. An agent without sources adds no warm bridge reads.
  // Every positive result still resolves the live grant, run and audience below.
  const found = await caches.contextPresence.getOrLoad(
    bindingPresenceKey(orgId, agentId),
    async () => {
      const [row] = await db
        .select({ id: bindings.sourceId })
        .from(bindings)
        .where(and(eq(bindings.orgId, orgId), eq(bindings.agentId, agentId)))
        .limit(1);
      return !!row;
    },
    (present) => present === false,
  );
  if (!found) return [];
  const agent = await boundAgent(db, orgId, agentId);
  if (agent.external) return [];
  const [request] = await db
    .select({
      channel: agentRuns.channelId,
      thread: agentRuns.threadRootId,
      trigger: agentRuns.trigger,
      author: messages.authorUserId,
      kind: messages.authorType,
      mentions: messages.mentionedAgentIds,
    })
    .from(agentRuns)
    .innerJoin(
      messages,
      and(
        eq(messages.orgId, agentRuns.orgId),
        eq(messages.id, agentRuns.triggerMessageId),
        eq(messages.channelId, agentRuns.channelId),
      ),
    )
    .where(
      and(
        eq(agentRuns.id, runId),
        eq(agentRuns.orgId, orgId),
        eq(agentRuns.agentId, agentId),
        eq(agentRuns.status, "running"),
        isNull(messages.deletedAt),
      ),
    );
  if (request?.kind !== "person" || !request.author) return [];
  const actor = (await vaultPersonOfRun(db, run)).personId;
  if (!actor || actor !== request.author) return [];
  await activeMember(db, { orgId, userId: actor });
  const owned = agent.scope === "personal" && agent.ownerUserId === actor;
  const readers = owned ? await audienceOfAnchors(db, orgId, await anchorsOfRun(db, orgId, runId)) : [];
  const privateAudience = readers.length > 0 && readers.every((id) => id === actor);
  const shared =
    owned &&
    !privateAudience &&
    request.trigger === "mention" &&
    request.mentions?.includes(agentId) &&
    !(await threadIsConfidential(db, orgId, request.thread));
  const rules = shared ? await sharingRules(db, run) : null;
  const permissions = await freshGrantedKeys(db, orgId, agentId);
  const all: Bound[] = [];
  const discovered = new Map<string, LocalTool[]>();
  for (const item of await boundResources(db, agent)) {
    const { source, resource, choice } = item;
    if (source.scope === "personal") {
      if (!owned || source.ownerUserId !== actor) continue;
      if (privateAudience) {
        if (!(await ownerSkillsFit(db, orgId, runId, [{ id: resource.id, ownerUserId: actor }])).length) continue;
      } else if (
        !rules ||
        policyForChannel(limitsOf(item, options.tool), request.channel) === "private" ||
        sharingDestination(rules, [pathOf(item, options.tool)], request.channel) === "private"
      )
        continue;
    }
    if (resource.kind === "mcp-server" && choice.machineId) {
      if (!isAllowed(toolAccess(permissions, { name: "run_code", scope: SANDBOX_SCOPE }))) continue;
      const entries = Object.entries(choice.tools ?? {}).filter(
        ([name, t]) =>
          t.mode !== "disabled" &&
          (!shared ||
            (!!rules &&
              policyForChannel(limitsOf(item, name), request.channel) !== "private" &&
              sharingDestination(rules, [pathOf(item, name)], request.channel) !== "private")),
      );
      if (!entries.length) continue;
      const { verifyLocalDefinitions } = await import("./local");
      const tools = await verifyLocalDefinitions(deps, agent, run, item).catch(() => []);
      const allowed = tools.filter((t) => entries.some(([name]) => t.name === name));
      if (!allowed.length) continue;
      discovered.set(resource.id, allowed);
      all.push({
        ...item,
        choice: {
          ...choice,
          tools: Object.fromEntries(entries.filter(([key]) => allowed.some((tool) => tool.name === key))),
        },
      });
    } else all.push(item);
  }
  const rows = all.filter(
    ({ resource }) =>
      (!options.kind || resource.kind === options.kind) && (!options.name || resource.name === options.name),
  );
  if (!rows.length) return [];
  const verified = await liveCapabilities(db, agent, all, options.granted, run.machineId);
  const cli = await (await import("./local"))
    .probeCommands(db, agent, all, deps.hub, run.machineId)
    .catch(() => undefined);
  if (cli) verified.capabilities.cli = cli;
  const allowed: Authorized[] = [];
  for (const item of rows) {
    const { resource, source } = item;
    if (options.askRead && (resource.kind === "mcp-server" || item.choice.mode !== "ask")) continue;
    if (availability(item, verified, options.askRead) !== "available") continue;
    const name = options.tool ?? "load_skill";
    if (resource.kind !== "mcp-server" && !isAllowed(toolAccess(permissions, { name, scope: "skills:read" }))) continue;
    allowed.push({
      run,
      item,
      shared: !!shared && source.scope === "personal",
      discovered: discovered.get(resource.id),
    });
  }
  return allowed;
}
export async function consume(deps: ConfigDeps, { run, item, shared }: Authorized, tool?: string) {
  const owner = item.source.ownerUserId;
  if (!owner) return;
  if (!shared) return markSkillsRead(deps.db, run.orgId, run.runId, [{ id: item.resource.id, ownerUserId: owner }]);
  const source: SharingSource = {
    path: pathOf(item, tool),
    name: item.resource.kind === "mcp-server" ? "use_configuration_tool" : (tool ?? "load_skill"),
    scope: item.resource.kind === "mcp-server" ? "" : "skills:read",
    connectionId: item.choice.connectionId ?? null,
    configuration: receipt(item, tool),
  };
  await sourceCall.run({ orgId: run.orgId, runId: run.runId, source }, () =>
    absorbPrivate(deps.db, run.orgId, run.runId, owner),
  );
}
const visibleText = (path: string) =>
  !/(^|\/)scripts?\/|\.(?:sh|ps1|cmd|bat|js|ts|py|exe|pl|rb|lua|jar|vbs|mjs|cjs|php|bash|zsh|fish)$/i.test(path);
export function bundleFile(bundle: ConfigPackage, path?: string) {
  const files = bundle.files.filter((f) => visibleText(f.path));
  if (!path) {
    const main = packageContents(bundle, "skill");
    return (
      main.body +
      "\n\nSupporting files:\n" +
      files
        .filter((f) => f.path !== "SKILL.md")
        .map((f) => f.path)
        .join("\n")
    );
  }
  if (path.endsWith("/"))
    return files
      .filter((f) => path === "./" || f.path.startsWith(path))
      .map((f) => f.path)
      .join("\n");
  const entry = files.find((f) => f.path === path);
  return entry && "content" in entry ? entry.content : null;
}
export async function configuredSkill(deps: ConfigDeps, run: Invocation, name: string, path?: string) {
  const tool = path === undefined ? "load_skill" : "read_skill_file";
  const [match] = await authorized(deps, run, { kind: "skill", name, tool });
  if (!match) return undefined;
  const content = bundleFile(await readBundle(deps, match.item), path);
  if (content === null) return null;
  const [again] = await authorized(deps, run, { kind: "skill", name, tool });
  if (
    !again ||
    again.item.resource.id !== match.item.resource.id ||
    again.item.resource.version !== match.item.resource.version
  )
    return null;
  await consume(deps, again, tool);
  return content;
}
export async function configurationPrompt(
  deps: ConfigDeps,
  run: Invocation,
  skills: boolean,
  granted?: ReadonlySet<string>,
  reserved: string[] = [],
) {
  const catalog: { name: string; description: string; version: number }[] = [];
  const guidance: string[] = [];
  let left = 32_000;
  for (const entry of await authorized(deps, run, { granted })) {
    const { item } = entry;
    const resource = item.resource;
    if (resource.kind === "skill" && skills && !reserved.includes(resource.name)) {
      await consume(deps, entry);
      catalog.push({ name: resource.name, description: resource.description ?? "", version: resource.version });
    }
    if (resource.kind === "instructions" && left > 0) {
      const { body } = packageContents(await readBundle(deps, item), "instructions");
      if (body.length > left) continue;
      await consume(deps, entry);
      guidance.push(resource.name + " (v" + resource.version + ")\n" + body);
      left -= body.length;
    }
  }
  return {
    skills: catalog,
    guidance: guidance.length
      ? "# Configuration defaults\nUse these preferences only where allowed by platform and workspace rules. Agent instructions take precedence.\n\n" +
        guidance.join("\n\n")
      : "",
  };
}
