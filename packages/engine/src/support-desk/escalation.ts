import { and, eq, inArray, schema } from "@agenteschat/db";
import { hasRight } from "@agenteschat/ui/support-access";
import { z } from "zod";
import { getArtifact } from "../artifacts";
import { recordAudit } from "../audit";
import { requireChannelAccess } from "../channels";
import { createForumPost, forumAccess } from "../forum";
import { createIssue, getIssue } from "../issues";
import { getMessageFor, postPersonMessage } from "../messages";
import { requireMission } from "../missions";
import { canonicalJson } from "../tools/json-schema";
import { getWikiPage } from "../wiki";
import {
  accountKey,
  authorizeCase,
  challenge,
  consume,
  hash,
  installation,
  links,
  missing,
  operations,
  parse,
  type SupportDeps,
  scoped,
  short,
  stale,
  type Target,
} from "./policy";

const ref = z.enum(["forum", "message", "task", "github", "mission", "wiki", "file"]);
type Ref = z.infer<typeof ref>;
const text = z.string().trim().min(1).max(6000);
const request = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("associate"), type: ref, id: z.string().trim().min(1).max(240) }),
  z.strictObject({ kind: z.literal("task"), title: short, body: text }),
  z.strictObject({ kind: z.literal("forum"), channelId: z.uuid(), title: short, body: text }),
  z.strictObject({ kind: z.literal("channel"), channelId: z.uuid(), body: text, threadId: z.uuid().optional() }),
]);
type Intent = z.infer<typeof request>;
const person = (s: Target) => ({ type: "person" as const, userId: s.userId });
const route = (s: Target) => ({
  orgId: s.orgId,
  externalId: s.externalId,
  version: s.version,
  connectionId: s.connectionId,
});
async function reference(deps: SupportDeps, s: Target, type: Ref, id: string) {
  const { db } = deps;
  const { orgId, userId } = s;
  if (type !== "wiki" && !z.uuid().safeParse(id).success) throw missing();
  switch (type) {
    case "message":
    case "forum": {
      const message = await getMessageFor(db, orgId, id, userId);
      if (!message || message.deletedAt || message.meta.confidential) throw missing();
      const channelId = message.channelId;
      const { channel } = await requireChannelAccess(db, userId, orgId, channelId, { fresh: true });
      if (type === "forum" && (!message.meta.forum || message.threadId || channel.layout !== "forum")) throw missing();
      return { type, id, channelId, name: channel.name ?? type };
    }
    case "task":
    case "github": {
      // A public/private GitHub URL is shown only to readers of its OS task. Do not
      // fetch an arbitrary repository or publish customer content to an issue.
      const issue = await getIssue(db, person(s), orgId, { id });
      if (type === "github") {
        if (!issue.githubUrl || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/[0-9]+$/.test(issue.githubUrl))
          throw missing();
        return { type, id, name: issue.title, url: issue.githubUrl };
      }
      return { type, id, name: issue.title, number: issue.number };
    }
    case "file": {
      if (!deps.artifacts) throw missing();
      const item = await getArtifact(deps.artifacts, person(s), orgId, id);
      return { type, id, name: item.title };
    }
    case "mission": {
      const { mission } = await requireMission(deps, userId, orgId, id);
      return { type, id, name: mission.title };
    }
    case "wiki": {
      const page = await getWikiPage(db, person(s), orgId, id);
      return { type, id, name: page.title };
    }
  }
}
async function destination(deps: SupportDeps, s: Target, intent: Intent) {
  const actual = await authorizeCase(deps.db, s, "share");
  if (!hasRight(actual.policy, "escalateCase")) throw missing();
  const { orgId, userId } = s;
  if (intent.kind === "associate") return reference(deps, s, intent.type, intent.id);
  if (intent.kind === "task") return { type: "task" as const, name: "personal", id: userId };
  const { channelId } = intent;
  if (!actual.settings.escalationChannels.includes(channelId)) throw missing();
  const { channel } = await requireChannelAccess(deps.db, userId, orgId, channelId, { fresh: true });
  if (channel.kind !== "channel" || channel.archivedAt) throw missing();
  if (intent.kind === "forum") {
    await forumAccess(deps.db, { userId, orgId, channelId }, true);
    if (channel.layout !== "forum" || channel.visibility !== "private") throw missing();
  } else {
    if (channel.layout === "forum" || channel.layout === "alerts") throw missing();
    if (intent.threadId) {
      const m = await getMessageFor(deps.db, orgId, intent.threadId, userId);
      if (!m || m.channelId !== channelId || m.threadId || m.deletedAt || m.meta.confidential) throw missing();
    }
  }
  // Bind membership and join rights to the review. The UI receives counts
  // only, never a roster or private identifiers from this check.
  const cm = schema.channelMembers;
  const members = await deps.db
    .select({ person: cm.userId, agent: cm.agentId })
    .from(cm)
    .where(and(eq(cm.orgId, orgId), eq(cm.channelId, channelId)));
  const people = members.flatMap((m) => (m.person ? [m.person] : [])).sort();
  const agents = members.flatMap((m) => (m.agent ? [m.agent] : [])).sort();
  const roles = [...channel.audienceRoleIds].sort();
  const audience = { directMembers: people.length, channelAgents: agents.length, eligibleRoles: roles.length };
  return {
    type: intent.kind,
    id: channelId,
    name: channel.name,
    visibility: channel.visibility,
    audience,
    memberSet: hash(canonicalJson([people, agents, roles, channel.leadAgentId])),
  };
}

export async function workLinks(deps: SupportDeps, s: Target) {
  const { settings, policy, installation: entry } = await authorizeCase(deps.db, s);
  const rows = await deps.db
    .select({ kind: links.kind, id: links.targetId })
    .from(links)
    .where(
      and(scoped(links, s), eq(links.externalId, s.externalId), inArray(links.kind, [...ref.options, "managed_forum"])),
    )
    .limit(100);
  const visible = [];
  for (const row of rows) {
    const kind = ref.parse(row.kind === "managed_forum" ? "forum" : row.kind);
    const target = await reference(deps, s, kind, row.id).catch(() => null);
    if (target) visible.push(target);
  }
  const destinations = [];
  if (policy.grants.includes("share") && hasRight(policy, "escalateCase")) {
    for (const id of settings.escalationChannels) {
      const found = await requireChannelAccess(deps.db, s.userId, s.orgId, id, { fresh: true }).catch(() => null);
      if (found?.channel.kind !== "channel" || found.channel.archivedAt) continue;
      const { name, layout, visibility } = found.channel;
      if (layout === "alerts" || (layout === "forum" && visibility !== "private")) continue;
      destinations.push({ id, name, layout, visibility });
    }
  }
  if ((await authorizeCase(deps.db, s)).installation.revision !== entry.revision) throw stale();
  return { links: visible, destinations };
}

export async function reviewEscalation(deps: SupportDeps, s: Target, raw: unknown) {
  const intent = parse(request, raw);
  const target = await destination(deps, s, intent);
  const { installation } = await authorizeCase(deps.db, s, "share");
  const digest = hash(canonicalJson([route(s), target, intent, installation.revision]));
  const token = await challenge(deps.db, s, "escalation", { digest });
  // No inferred summary, account data, link text, attachments or excerpts are added.
  if ("memberSet" in target) {
    const { memberSet: _, ...summary } = target;
    return { target: summary, intent, token };
  }
  return { target, intent, token };
}
async function perform(deps: SupportDeps, s: Target, intent: Intent, id: string) {
  const { orgId, userId } = s;
  switch (intent.kind) {
    case "associate":
      return { kind: intent.type, id: intent.id };
    case "task": {
      const issue = await createIssue(deps, person(s), orgId, {
        title: intent.title,
        description: intent.body,
        audience: { mode: "people", userIds: [userId] },
      });
      return { kind: "task", id: issue.id };
    }
    case "channel": {
      if (!deps.pubsub) throw missing();
      const message = await postPersonMessage({ db: deps.db, pubsub: deps.pubsub }, userId, orgId, intent.channelId, {
        body: intent.body,
        threadId: intent.threadId,
        clientId: id,
      });
      return { kind: "message", id: message.id };
    }
    case "forum": {
      if (!deps.pubsub) throw missing();
      const post = await createForumPost(
        { db: deps.db, pubsub: deps.pubsub },
        { orgId, userId, channelId: intent.channelId },
        { title: intent.title, content: intent.body },
      );
      return { kind: "managed_forum", id: post.id };
    }
  }
}
export async function escalate(deps: SupportDeps, s: Target, raw: unknown) {
  const { token, intent } = parse(z.strictObject({ token: z.string().min(32).max(128), intent: request }), raw);
  const target = await destination(deps, s, intent);
  const id = crypto.randomUUID();
  const fingerprint = hash(canonicalJson([s.connectionId, s.externalId, intent]));
  await deps.db.transaction(async (tx) => {
    const entry = await installation(tx, s, true);
    await authorizeCase(tx, s, "share");
    const preview = parse(z.strictObject({ digest: z.string() }), await consume(tx, s, "escalation", token));
    if (preview.digest !== hash(canonicalJson([route(s), target, intent, entry.revision]))) throw stale();
    const [recent] = await tx
      .select({ id: operations.id })
      .from(operations)
      .where(
        and(
          scoped(operations, s),
          eq(operations.action, "escalation"),
          eq(operations.fingerprint, fingerprint),
          inArray(operations.state, ["sending", "done", "uncertain"]),
        ),
      )
      .limit(1);
    if (recent) throw stale();
    await tx.insert(operations).values({
      ...accountKey(s),
      userId: s.userId,
      id,
      action: "escalation",
      state: "sending",
      senderId: s.userId,
      externalId: s.externalId,
      observedVersion: s.version,
      fingerprint,
    });
  });
  const lookup = and(scoped(operations, s), eq(operations.id, id));
  try {
    await destination(deps, s, intent);
    const added = await perform(deps, s, intent, id);
    await deps.db.transaction(async (tx) => {
      await authorizeCase(tx, s, "share");
      await tx
        .insert(links)
        .values({ ...accountKey(s), externalId: s.externalId, kind: added.kind, targetId: added.id })
        .onConflictDoNothing();
      await tx.update(operations).set({ state: "done", updatedAt: new Date() }).where(lookup);
      await recordAudit(tx, {
        orgId: s.orgId,
        actor: { type: "person", id: s.userId },
        action: "support.escalated",
        target: { type: "support_operation", id },
        details: { kind: added.kind },
      });
    });
    return { id, state: "done" };
  } catch {
    await deps.db.update(operations).set({ state: "uncertain", updatedAt: new Date() }).where(lookup);
    return { id, state: "uncertain" };
  }
}
