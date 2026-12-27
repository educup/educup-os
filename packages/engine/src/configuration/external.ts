import { and, eq, gt, isNull, schema } from "@agenteschat/db";
import { threadIsConfidential } from "../confidential";
import { NotFoundError } from "../errors";
import { getRequestAccess } from "../external-agents/approvals";
import { invocation } from "../external-agents/context";
import { principalStillLive } from "../external-agents/events";
import type { ExternalAgentPrincipal } from "../external-agents/principal";
import { requestAccess } from "../external-agents/t3-context";
import { audienceOfAnchors } from "../personal-agents/reach";
import { type ConfigDeps, resourcePolicy } from "./access";
import { boundAgent, boundResources } from "./bindings";
import { compatibility, type EffectiveNeeds, packageContents } from "./contract";
import { bundleFile, policyForChannel, readBundle } from "./runtime";

/** A wake is a reference, not a standing grant. Require the live principal and the human's
 * original, addressed message on every page. Only material explicitly released to this provider
 * is eligible. In v1 external clients cannot drive a person's computer or see pending previews. */
async function eligibleExternalConfiguration(deps: ConfigDeps, p: ExternalAgentPrincipal, wake: string) {
  const { db } = deps;
  const missing = () => new NotFoundError();
  if (!p.scopes.includes("read") || !(await principalStillLive(db, p))) throw missing();
  const view = await invocation(db, p, wake);
  if (!view || view.author.type !== "person" || !view.author.id) throw missing();
  const w = schema.externalAgentWakes;
  const [current] = await db
    .select({ id: w.id })
    .from(w)
    .where(
      and(
        eq(w.id, wake),
        eq(w.agentId, p.agentId),
        eq(w.orgId, p.orgId),
        eq(w.messageId, view.message_id),
        isNull(w.cancelledAt),
        gt(w.createdAt, new Date(Date.now() - 3600_000)),
      ),
    );
  if (!current) throw missing();
  if (p.t3) await requestAccess(db, p, view.message_id, wake);
  const access = await getRequestAccess(db, p, view.message_id);
  if (
    !access.addressed ||
    access.actor_id !== view.author.id ||
    access.channel_id !== view.conversation_id ||
    ("cancelled" in access && access.cancelled) ||
    access.linked_case ||
    (await threadIsConfidential(db, p.orgId, view.thread_root_id ?? view.message_id))
  )
    throw missing();
  const agent = await boundAgent(db, p.orgId, p.agentId);
  if (!agent.external) throw missing();
  const readers = await audienceOfAnchors(db, p.orgId, [access.channel_id]);
  const onlyOwner =
    view.conversation_kind === "dm" && readers.length > 0 && readers.every((id) => id === view.author.id);
  const items = await boundResources(db, agent);
  return items.filter(({ choice, resource, source }) => {
    if (!choice.external || choice.mode !== "allow" || resource.kind === "mcp-server") return false;
    if (source.scope === "personal") {
      if (source.ownerUserId !== view.author.id || agent.ownerUserId !== view.author.id) return false;
      if (!onlyOwner) {
        const limits = [resourcePolicy.parse(source.policy), ...(choice.policy ? [choice.policy] : [])];
        if (policyForChannel(limits, access.channel_id) !== "channel") return false;
      }
    }
    return compatibility(resource.requirements as EffectiveNeeds, { local: false }) === "available";
  });
}
export async function externalConfiguration(
  deps: ConfigDeps,
  p: ExternalAgentPrincipal,
  op: "list_skills" | "get_agent_guidance" | "read_skill" | "read_skill_file",
  args: { wake_id: string; name?: string; path?: string; offset?: number },
) {
  const rows = await eligibleExternalConfiguration(deps, p, args.wake_id);
  const skills = rows.filter((r) => r.resource.kind === "skill");
  const offset = args.offset ?? 0;
  if (op === "list_skills")
    return {
      skills: skills
        .slice(offset, offset + 50)
        .map(({ resource: r }) => ({ name: r.name, description: r.description, version: r.version })),
      next_offset: offset + 50 < skills.length ? offset + 50 : null,
    };
  const selected =
    op === "get_agent_guidance"
      ? rows.filter((r) => r.resource.kind === "instructions")
      : skills.filter((r) => r.resource.name === args.name);
  if (op !== "get_agent_guidance" && selected.length !== 1) throw new NotFoundError();
  const sections: string[] = [];
  for (const item of selected) {
    const bundle = await readBundle(deps, item);
    const text =
      op === "get_agent_guidance"
        ? packageContents(bundle, "instructions").body
        : bundleFile(bundle, op === "read_skill_file" ? args.path : undefined);
    if (text === null) throw new NotFoundError();
    sections.push(text);
    if (sections.reduce((sum, t) => sum + t.length, 0) > offset + 32000) break;
  }
  const current = await eligibleExternalConfiguration(deps, p, args.wake_id);
  if (
    !selected.every((item) =>
      current.some((r) => r.resource.id === item.resource.id && r.resource.version === item.resource.version),
    )
  )
    throw new NotFoundError();
  const body = sections.join("\n\n");
  return {
    text: body.slice(offset, offset + 32000),
    next_offset: body.length > offset + 32000 ? offset + 32000 : null,
    enforcement: "The external client must apply these preferences within its own platform policies.",
  };
}
