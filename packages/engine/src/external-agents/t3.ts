import { createHash, randomBytes } from "node:crypto";
import { and, type Database, eq, gt, isNotNull, isNull, schema, sql } from "@agenteschat/db";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import { audienceSql } from "../audience";
import { type McpSession, mcpSessionOver, tolerantMcpFetch } from "../connectors/mcp";
import { openSecret, sealSecret, sha256 } from "../crypto";
import { ForbiddenError, ValidationError } from "../errors";
import { callbackFetch } from "../net-guard";
import { can, getMembership } from "../organizations";
import { standingRefusal } from "../standing";
import { inboundConsent } from "./consultation-source";
import {
  clearExternalToken,
  type ExternalDeps,
  managedExternalAgent,
  managesExternalAgent,
  requireChange,
} from "./manage";
import { type ExternalAgentPrincipal, tokenPrincipal } from "./principal";
import { externalAccessMode } from "./reach";
import { t3Choices, t3Proof } from "./t3-oauth";
import { wakeById } from "./wakes";

export async function recordT3Identity(db: Database, p: ExternalAgentPrincipal) {
  if (!p.t3 || p.grantId) return false;
  const where = and(eq(externalAgents.orgId, p.orgId), eq(externalAgents.agentId, p.agentId));
  const [row] = await db.select({ hash: externalAgents.tokenHash }).from(externalAgents).where(where);
  if (!row?.hash || p.principal !== tokenPrincipal(p.agentId, row.hash)) return false;
  const [verified] = await db
    .update(externalAgents)
    .set({ identityVerifiedAt: new Date() })
    .where(and(where, eq(externalAgents.tokenHash, row.hash)))
    .returning({ id: externalAgents.agentId });
  return !!verified;
}

export async function verifiedT3Connection(db: Database, p: ExternalAgentPrincipal) {
  if (!p.t3 || !p.scopes.includes("read")) return null;
  const [row] = await db
    .select({ binding: b, hash: externalAgents.tokenHash, agent: agents })
    .from(b)
    .innerJoin(externalAgents, eq(externalAgents.agentId, b.agentId))
    .innerJoin(agents, and(eq(agents.id, b.agentId), eq(agents.orgId, b.orgId)))
    .where(
      and(
        eq(b.orgId, p.orgId),
        eq(b.agentId, p.agentId),
        isNotNull(b.credential),
        isNotNull(b.threadId),
        isNotNull(b.projectId),
        gt(b.expires, new Date()),
        isNull(agents.archivedAt),
        isNull(agents.deletedAt),
        isNull(agents.adminHoldAt),
        isNull(agents.operatorHoldAt),
        p.grantId ? undefined : isNotNull(externalAgents.identityVerifiedAt),
      ),
    );
  if (!row || (!p.grantId && (!row.hash || p.principal !== tokenPrincipal(p.agentId, row.hash)))) return null;
  const { binding, agent } = row;
  const manager = await getMembership(db, binding.owner, p.orgId, { fresh: true });
  if (
    !manager ||
    !managesExternalAgent(agent, binding.owner, manager) ||
    (await standingRefusal(db, p.orgId, p.agentId, { fresh: true }))
  )
    return null;
  const personal = agent.scope === "personal";
  if (personal && (agent.ownerUserId !== binding.owner || !binding.allowedUsers.includes(binding.owner))) return null;
  const proof = await t3Proof(db, p, binding);
  return proof ? { binding, proof, personal } : null;
}

export async function activeT3Access(db: Database, p: ExternalAgentPrincipal, requested?: string) {
  const connection = await verifiedT3Connection(db, p);
  if (!connection) return null;
  const { binding, proof, personal } = connection;
  const id = requested ?? binding.activeWake;
  if (!id) return null;
  const w = schema.externalAgentWakes;
  const [wake] = await db
    .select()
    .from(w)
    .where(and(eq(w.id, id), eq(w.orgId, p.orgId), eq(w.agentId, p.agentId), isNull(w.cancelledAt)));
  if (!wake) return null;
  const active =
    binding.activeWake === id &&
    ["sending", "running", "uncertain", "waiting"].includes(binding.state) &&
    (binding.state !== "waiting" || !!binding.remoteRun);
  // Only requests actually dispatched to this personal binding may outlive the bridge turn.
  const previous = wake.contextSources?.t3Access;
  // Before generation markers, a recorded read pinned the reverse connection.
  const retained = wake.contextSources?.t3Generation
    ? wake.contextSources.t3Generation === binding.generation
    : !!previous;
  if (!active && (!requested || !personal || !retained)) return null;
  if (previous && (previous.principal !== proof.principal || previous.link !== proof.link)) return null;
  return (await currentT3Source(db, binding, wake, !active)) ? { id, proof, binding, wake, active } : null;
}
export async function activeT3Wake(db: Database, p: ExternalAgentPrincipal) {
  return (await activeT3Access(db, p))?.id ?? null;
}

const { t3Bindings: b, externalAgents, agents, channelMembers: members, messages } = schema;
export type Binding = typeof b.$inferSelect;
type Wake = typeof schema.externalAgentWakes.$inferSelect;

/** A private question goes to the worker only. Never use it as a human invocation for reverse MCP tools. */
export async function currentT3Work(db: Database, r: Binding, wake: Wake) {
  if (wake.reason !== "consultation" && wake.reason !== "note") return currentT3Source(db, r, wake);
  const { orgId, agentId, owner } = r;
  if (wake.cancelledAt || (await standingRefusal(db, orgId, agentId, { fresh: true }))) return null;
  const { agentConsultations: c, externalAgentWakes: w } = schema;
  const [row] = await db
    .select({ agent: agents, question: c })
    .from(c)
    .innerJoin(agents, and(eq(agents.id, c.targetAgentId), eq(agents.orgId, c.orgId)))
    .innerJoin(b, and(bindingWhere(r), eq(b.activeWake, wake.id)))
    .innerJoin(
      w,
      and(
        eq(w.id, wake.id),
        eq(w.agentId, c.targetAgentId),
        eq(w.orgId, c.orgId),
        eq(w.messageId, c.messageId),
        isNull(w.cancelledAt),
      ),
    )
    .where(
      and(
        eq(c.orgId, orgId),
        eq(c.targetAgentId, agentId),
        eq(c.channelId, wake.channelId),
        eq(c.messageId, wake.messageId),
        eq(c.status, "open"),
        gt(c.expiresAt, new Date()),
      ),
    );
  if (!row?.question.forUserId || !r.allowedUsers.includes(row.question.forUserId)) return null;
  const manager = await getMembership(db, owner, orgId, { fresh: true });
  if (
    !manager ||
    !managesExternalAgent(row.agent, owner, manager) ||
    !(await getMembership(db, row.question.forUserId, orgId, { fresh: true }))
  )
    return null;
  if ((await inboundConsent(db, row.question)) !== "current") return null;
  const event = await wakeById(db, wake.id);
  if (event?.view.consultation?.id !== row.question.id || event.view.author.id !== row.question.askerAgentId)
    return null;
  return { agent: row.agent, view: event.view, question: row.question };
}

export async function currentT3Source(db: Database, r: Binding, wake: Wake, followUp = false) {
  const { orgId, agentId, owner } = r;
  const view = (await wakeById(db, wake.id))?.view;
  const user = view?.author.id;
  if (!user || view.author.type !== "person" || !view.untrusted_snippet || !r.allowedUsers.includes(user)) return null;
  if (await standingRefusal(db, orgId, agentId, { fresh: true })) return null;
  const manager = await getMembership(db, owner, orgId, { fresh: true });
  if (!manager || !(await getMembership(db, user, orgId, { fresh: true }))) return null;
  const [row] = await db
    .select({
      agent: agents,
      workspace: schema.organizations.name,
      token: sql<boolean>`${schema.externalAgents.tokenHash} is not null`,
      canAsk: sql<boolean>`coalesce(jsonb_array_length(${schema.externalAgents.consultationPolicy}->'canAsk'), 0)>0`,
      body: messages.body,
      mentions: messages.mentionedAgentIds,
    })
    .from(agents)
    .innerJoin(schema.organizations, eq(schema.organizations.id, agents.orgId))
    .innerJoin(schema.externalAgents, eq(schema.externalAgents.agentId, agents.id))
    .innerJoin(b, and(bindingWhere(r), eq(b.agentId, agents.id), followUp ? undefined : eq(b.activeWake, wake.id)))
    .innerJoin(
      messages,
      and(
        eq(messages.orgId, orgId),
        eq(messages.id, wake.messageId),
        eq(messages.channelId, wake.channelId),
        eq(messages.authorUserId, user),
        isNull(messages.editedAt),
        isNull(messages.deletedAt),
      ),
    )
    .innerJoin(members, and(eq(members.orgId, orgId), eq(members.channelId, wake.channelId), eq(members.userId, user)))
    .where(
      and(
        eq(agents.orgId, orgId),
        eq(agents.id, agentId),
        eq(agents.external, true),
        isNull(agents.deletedAt),
        isNull(agents.archivedAt),
        audienceSql("agents", sql`${user}::text`, { channelId: sql`${wake.channelId}::uuid` }),
      ),
    );
  if (!row || !managesExternalAgent(row.agent, owner, manager)) return null;
  const personal = row.agent.scope === "personal";
  if (personal ? user !== owner || row.agent.ownerUserId !== owner : !can(manager, "manage_agents")) return null;
  if (view.conversation_kind === "dm") {
    if (wake.reason !== "dm") return null;
  } else if (
    wake.reason !== "mention" ||
    !row.mentions.includes(agentId) ||
    (!personal && !r.allowedChannels.includes(wake.channelId))
  )
    return null;
  const access = await externalAccessMode(db, agentId, wake.id);
  return access ? { ...row, view, access } : null;
}

export type T3Deps = ExternalDeps & {
  publicUrl: string;
  fetch?: typeof fetch;
};
export { T3_JOB } from "./t3-job";

const id = z.string().min(1).max(256);
export const t3Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status") }),
  z.object({
    action: z.literal("reverse_oauth"),
    code: z
      .string()
      .regex(/^[a-f0-9]{24}$/)
      .nullable(),
  }),
  z.object({ action: z.literal("connect"), url: z.string().max(512) }),
  z.object({ action: z.literal("disconnect") }),
  z.object({ action: z.literal("list"), environmentId: id.optional(), search: z.string().max(256).optional() }),
  z.object({
    action: z.literal("bind"),
    environmentId: id,
    threadId: id,
    users: z.array(id).max(200),
    channels: z.array(z.uuid()).max(200),
    acknowledged: z.literal(true),
  }),
]);
const invalid = () => new ValidationError("T3 connection unavailable", "t3.unavailable");
const aad = (r: Pick<Binding, "orgId" | "owner" | "agentId" | "origin">) =>
  JSON.stringify(["t3", r.orgId, r.agentId, r.owner, r.origin]);
const redirect = (d: T3Deps, org: string, agent: string) =>
  new URL(`/api/app/organizations/${org}/external-agents/${agent}/t3/callback`, d.publicUrl).href;
export function t3Origin(input: string) {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw invalid();
  }
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/mcp"
  )
    throw invalid();
  return url.origin;
}

async function oauth(d: T3Deps, origin: string, method: "register" | "token", body: Record<string, unknown>) {
  const register = method === "register";
  const response = await tolerantMcpFetch(d.fetch ?? callbackFetch())(`${origin}/oauth/mcp/${method}`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(12000),
    headers: { "Content-Type": register ? "application/json" : "application/x-www-form-urlencoded" },
    body: register ? JSON.stringify(body) : new URLSearchParams(body as Record<string, string>).toString(),
  });
  if (!response.ok || !response.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    await response.body?.cancel();
    throw invalid();
  }
  return response.json() as Promise<unknown>;
}
export const bindingWhere = (r: Binding) =>
  and(eq(b.orgId, r.orgId), eq(b.agentId, r.agentId), eq(b.generation, r.generation));
export async function t3Session(d: T3Deps, r: Binding) {
  if (!r.credential || !r.expires || r.expires.getTime() <= Date.now()) throw invalid();

  const token = await openSecret(d.keyWrappers, r.credential, aad(r));
  const url = new URL(`${r.origin}/mcp`);
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
    fetch: tolerantMcpFetch(d.fetch ?? callbackFetch()),
  });
  const session = await mcpSessionOver(transport, AbortSignal.timeout(30000), true);
  return {
    ...session,
    callTool: async (name: string, args: Record<string, unknown>) => {
      const result = await session.callTool(name, args);
      // Provider responses never get to echo the bearer into the settings page or a conversation.
      if (result.content.includes(token) || JSON.stringify(result.data ?? null).includes(token)) throw invalid();
      return result;
    },
  };
}
export async function t3Call<T>(
  s: McpSession,
  name: "t3_environment_links" | "t3_thread_list" | "t3_thread_read" | "t3_thread_send" | "t3_thread_wait",
  args: Record<string, unknown>,
  shape: z.ZodType<T>,
) {
  const result = await s.callTool(name, args);
  if (result.isError) throw invalid();
  return shape.parse(result.data ?? JSON.parse(result.content));
}
const links = z.object({
  environmentId: id,
  links: z.array(z.object({ environmentId: id, label: z.string(), status: z.string(), access: z.string() })),
});
const thread = z.object({
  projectId: id.nullish(),
  threadId: id,
  title: z.string(),
  relationshipToParent: z.string().nullish(),
  pinned: z.boolean().optional(),
});
export const selectable = (t: z.infer<typeof thread>, personal: boolean) =>
  t.relationshipToParent !== "subagent" && (personal || (!t.pinned && !/orchestrator/i.test(t.title)));
export async function configureT3(
  d: T3Deps,
  owner: string,
  orgId: string,
  agentId: string,
  input: z.infer<typeof t3Action>,
) {
  await requireChange(d.db, owner, orgId, agentId);
  const { agent, row } = await managedExternalAgent(d.db, owner, orgId, agentId);
  const where = and(eq(b.orgId, orgId), eq(b.agentId, agentId));
  const [r] = await d.db.select().from(b).where(where);
  if (input.action === "disconnect") {
    await d.db.transaction(async (tx) => {
      // A credential installed in the previous project must not follow a rebind.
      if (!r) return;
      const [external] = await tx
        .select({ hint: externalAgents.tokenHint })
        .from(externalAgents)
        .where(eq(externalAgents.agentId, agentId))
        .for("update");
      const [detached] = await tx.delete(b).where(bindingWhere(r)).returning({ threadId: b.threadId });
      if (detached?.threadId && external) {
        if (external.hint) await clearExternalToken(tx, owner, orgId, agentId, external.hint);
        await tx
          .update(externalAgents)
          .set({ template: "t3" })
          .where(and(eq(externalAgents.agentId, agentId), isNull(externalAgents.template)));
      }
    });
    return { state: "disconnected" };
  }
  if (r && r.owner !== owner) return { state: "managed", integration: "t3" as const };
  if (input.action === "reverse_oauth") {
    if (!r?.threadId || !r.projectId || r.owner !== owner) throw invalid();
    const code = input.code;
    if (code && !(await t3Choices(d.db, r)).some((c) => c.value === code)) throw invalid();
    const [updated] = await d.db
      .update(b)
      .set({
        oauthRevision: crypto.randomUUID(),
        reverseOAuth: code ? { code, link: crypto.randomUUID(), verifiedAt: null } : null,
      })
      .where(and(bindingWhere(r), eq(b.oauthRevision, r.oauthRevision)))
      .returning({ state: b.state });
    if (!updated) throw invalid();
    return { state: updated.state };
  }
  if (input.action === "status") {
    const oauthChoices = r ? await t3Choices(d.db, r) : [];
    const selected = r?.reverseOAuth;
    const oauth = selected && oauthChoices.some((c) => c.value === selected.code) ? selected : null;
    const verified =
      row.template === "t3" || r
        ? {
            integration: "t3" as const,
            identityVerifiedAt: row.tokenHash ? (row.identityVerifiedAt?.toISOString() ?? null) : null,
          }
        : {};
    return r
      ? {
          ...verified,
          oauthChoices,
          oauthCode: oauth?.code ?? null,
          oauthVerifiedAt: oauth?.verifiedAt ?? null,
          projectId: r.projectId,
          state: r.expires && r.expires.getTime() <= Date.now() ? "expired" : r.state,
          url: `${r.origin}/mcp`,
          environmentId: r.environmentId,
          threadId: r.threadId,
          users: r.allowedUsers,
          channels: r.allowedChannels,
          expires: r.expires?.toISOString(),
        }
      : { state: "disconnected", ...verified };
  }
  if (input.action === "connect") {
    const origin = t3Origin(input.url);
    if (r && r.origin !== origin) throw invalid();
    const redirect_uri = redirect(d, orgId, agentId);
    const { client_id } = z.object({ client_id: z.string().min(1).max(10240) }).parse(
      await oauth(d, origin, "register", {
        client_name: "agentes.chat",
        redirect_uris: [redirect_uri],
        grant_types: ["authorization_code"],
        token_endpoint_auth_method: "none",
      }),
    );
    const state = randomBytes(32).toString("base64url"),
      verifier = randomBytes(32).toString("base64url");
    const code_challenge = createHash("sha256").update(verifier).digest("base64url");
    const wrapper = d.keyWrappers[0];
    if (!wrapper) throw invalid();
    const secret = await sealSecret(wrapper, verifier, aad({ owner, orgId, agentId, origin }) + state);
    const values = {
      pending: JSON.stringify({ hash: sha256(state), client_id, secret }),
      pendingUntil: new Date(Date.now() + 600000),
    };
    if (r) await d.db.update(b).set(values).where(bindingWhere(r));
    else await d.db.insert(b).values({ orgId, agentId, owner, origin, ...values });
    return {
      authorize:
        origin +
        "/oauth/mcp/authorize?" +
        new URLSearchParams({
          client_id,
          redirect_uri,
          response_type: "code",
          code_challenge,
          code_challenge_method: "S256",
          state,
          resource: `${origin}/mcp`,
          scope: "orchestration:read orchestration:operate",
        }),
    };
  }
  if (!r) throw invalid();
  const s = await t3Session(d, r);
  try {
    // The links tool is hidden when linked environments are disabled in T3 Labs.
    // The connected origin still addresses its own environment in that case.
    const env = await t3Call(s, "t3_environment_links", {}, links).catch(() => ({
      environmentId: r.origin,
      links: [] as z.infer<typeof links>["links"],
    }));
    const environments = [
      { value: env.environmentId, label: env.environmentId },
      ...env.links
        .filter((x) => x.status === "reachable" && x.access !== "read-only")
        .map((x) => ({ value: x.environmentId, label: x.label })),
    ];
    const environmentId = input.environmentId ?? env.environmentId;
    if (!environments.some((x) => x.value === environmentId)) throw invalid();
    const target = environmentId === env.environmentId ? {} : { environmentId };
    if (input.action === "list") {
      const { threads } = await t3Call(
        s,
        "t3_thread_list",
        { ...target, allProjects: true, limit: 100, ...(input.search ? { titleContains: input.search } : {}) },
        z.object({ threads: z.array(thread) }),
      );
      return {
        environments,
        environmentId,
        threads: threads
          .filter((t) => selectable(t, agent.scope === "personal"))
          .map((t) => ({ value: t.threadId, label: t.title })),
      };
    }
    if (r.threadId || (agent.scope !== "personal" && !input.users.length)) throw invalid();
    const { thread: t } = await t3Call(
      s,
      "t3_thread_read",
      { ...target, threadId: input.threadId, limit: 1, maxCharsPerItem: 1 },
      z.object({ thread: thread.extend({ archived: z.boolean(), readOnly: z.boolean().optional() }) }),
    );
    if (t.threadId !== input.threadId || t.archived || t.readOnly || !selectable(t, agent.scope === "personal"))
      throw invalid();
    await d.db.transaction(async (tx) => {
      const [a] = await tx.select().from(externalAgents).where(eq(externalAgents.agentId, agentId)).for("update");
      if (!a) throw invalid();
      const changed = await tx
        .update(b)
        .set({
          environmentId: target.environmentId ?? "",
          threadId: t.threadId,
          projectId: t.projectId ?? null,
          cursor: a.wakeSeq,
          allowedUsers: agent.scope === "personal" ? [owner] : input.users,
          allowedChannels: agent.scope === "personal" ? [] : input.channels,
          state: "ready",
        })
        .where(and(bindingWhere(r), isNull(b.threadId)))
        .returning({ id: b.agentId });
      if (!changed.length) throw invalid();
    });
    return { state: "ready" };
  } finally {
    await s.close().catch(() => {});
  }
}

export async function finishT3(
  d: T3Deps,
  owner: string,
  orgId: string,
  agentId: string,
  query: { state: string; iss: string; code: string },
) {
  await requireChange(d.db, owner, orgId, agentId);
  await managedExternalAgent(d.db, owner, orgId, agentId);
  const [r] = await d.db
    .select()
    .from(b)
    .where(and(eq(b.orgId, orgId), eq(b.agentId, agentId), eq(b.owner, owner)));
  if (!r?.pending || !r.pendingUntil || r.pendingUntil.getTime() < Date.now() || query.iss !== r.origin)
    throw new ForbiddenError();
  const { hash, client_id, secret } = JSON.parse(r.pending);
  if (hash !== sha256(query.state)) throw new ForbiddenError();
  const claimed = await d.db
    .update(b)
    .set({ pending: null, pendingUntil: null })
    .where(and(bindingWhere(r), eq(b.pending, r.pending)))
    .returning({ agent: b.agentId });
  if (!claimed.length) throw invalid();
  const code_verifier = await openSecret(d.keyWrappers, secret, aad(r) + query.state);
  const token = z
    .object({ access_token: z.string().min(1), scope: z.string(), expires_in: z.number().positive() })
    .parse(
      await oauth(d, r.origin, "token", {
        grant_type: "authorization_code",
        client_id,
        redirect_uri: redirect(d, orgId, agentId),
        code: query.code,
        code_verifier,
        resource: `${r.origin}/mcp`,
      }),
    );
  const wrapper = d.keyWrappers[0];
  if (!wrapper || !token.scope.split(" ").includes("orchestration:operate")) throw invalid();
  const credential = await sealSecret(wrapper, token.access_token, aad(r));
  await d.db.transaction(async (tx) => {
    const updated = await tx
      .update(b)
      .set({
        credential,
        expires: new Date(Date.now() + token.expires_in * 1000),
        ...(!r.threadId ? { state: "connected" } : {}),
      })
      .where(and(bindingWhere(r), isNull(b.pending)))
      .returning({ thread: b.threadId });
    if (!updated.length) throw invalid();
  });
}
