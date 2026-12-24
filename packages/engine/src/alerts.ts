import { createHash } from "node:crypto";
import { and, type Database, eq, inArray, isNotNull, isNull, schema, sql } from "@agenteschat/db";
import {
  ALERT_HISTORY_MAX,
  ALERT_REPEAT_THROTTLE_MS,
  type AlertEvent,
  type AlertMeta,
  type AlertRule,
  type AlertSettings,
  AlertSettingsSchema,
  type AlertUpsert,
  AlertUpsertSchema,
} from "./alerts-schema";
import { isChannelMember } from "./channels";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishMessageCreated } from "./events";
import { agentHandle, type ForumScope, forumAccess, lockForumPost, newForumPost } from "./forum";
import type { ForumPost } from "./forum-schema";
import { INTEGRATION_LIMITS, type IntegrationPrincipal } from "./integrations/apps";
import { appAuthorOf } from "./integrations/author";
import { claimImport } from "./integrations/forum";
import {
  announceAppPost,
  consumeIntegration,
  HIDDEN_TEXT,
  INTEGRATION_RATE,
  type TrafficDeps,
} from "./integrations/traffic";
import { insertMessageWithRuns, type MessageView, messageView } from "./messages";
import { notificationSnippet, notify } from "./notifications";
import { enqueueIndex } from "./search";
import { closedRefusal } from "./standing";

const { alertSettings, channels, channelMembers, messages, orgRoles, organizationMemberRoles } = schema;
type Person = ForumScope & { userId: string };
/** Nobody named: an alert's words wake no agent and mention no one (ADR 0308). */
const NO_MENTIONS = { written: [] as string[], current: [] as string[] };

const whereSettings = ({ orgId, channelId }: ForumScope) =>
  and(eq(alertSettings.orgId, orgId), eq(alertSettings.channelId, channelId));

async function alertConfig(db: Database, s: ForumScope) {
  const [row] = await db.select().from(alertSettings).where(whereSettings(s));
  return { settings: AlertSettingsSchema.parse(row?.settings ?? {}), owner: row?.configuredBy ?? null };
}

/** The channel's alert rules for its managers; others only learn whether rules may assign agents. */
export async function getAlertSettings(db: Database, s: Person) {
  const { canManage } = await forumAccess(db, s);
  const { settings } = await alertConfig(db, s);
  return {
    autoResolveInfo: settings.autoResolveInfo,
    agentRules: settings.agentRules,
    rules: canManage ? settings.rules : [],
    canManage,
  };
}

/** A manager's rules: notify channel members or roles, assign a workspace agent of the channel. */
export async function setAlertSettings(db: Database, s: Person, patch: Partial<AlertSettings>) {
  const { orgId, channelId, userId } = s;
  return db.transaction(async (tx) => {
    await tx
      .select({ id: channels.id })
      .from(channels)
      .where(and(eq(channels.orgId, orgId), eq(channels.id, channelId)))
      .for("update");
    const { canManage, canCall, standing } = await forumAccess(tx, s);
    if (!canManage) throw new ForbiddenError();
    const refusal = closedRefusal(standing);
    if (refusal) throw refusal;
    const current = await alertConfig(tx, s);
    const settings = AlertSettingsSchema.parse({ ...current.settings, ...patch });
    for (const rule of patch.rules ?? []) {
      const a = rule.action;
      if (a.type === "notify") {
        for (const id of a.userIds)
          if (!(await isChannelMember(tx, orgId, channelId, id))) throw new ValidationError("Choose a channel member");
        if (a.roleIds.length) {
          const found = await tx
            .select({ id: orgRoles.id })
            .from(orgRoles)
            .where(and(eq(orgRoles.orgId, orgId), inArray(orgRoles.id, a.roleIds)));
          if (found.length !== new Set(a.roleIds).size) throw new ValidationError("Choose a role of this workspace");
        }
      } else if (!canCall || !(await agentHandle(tx, s, a.agentId))) throw new ForbiddenError();
    }
    // The rules run with the authority of who last changed them.
    const configuredBy = patch.rules || patch.agentRules !== undefined ? userId : current.owner;
    await tx
      .insert(alertSettings)
      .values({ orgId, channelId, settings, configuredBy })
      .onConflictDoUpdate({ target: alertSettings.channelId, set: { settings, configuredBy } });
    return { ...settings, canManage };
  });
}

/** The enabled rules this event matches, in their order. Pure: every condition reads the same alert. */
export function matchAlertRules(
  settings: AlertSettings,
  alert: Pick<AlertMeta, "severity" | "source">,
  event: AlertEvent,
): AlertRule[] {
  const source = (alert.source ?? "").toLowerCase();
  return settings.rules.filter((rule) => {
    const c = rule.conditions;
    return (
      rule.enabled &&
      c.events.includes(event) &&
      (!c.severities?.length || c.severities.includes(alert.severity)) &&
      (!c.sources?.length || c.sources.some((x) => x.toLowerCase() === source))
    );
  });
}

async function ruleOwner(db: Database, s: ForumScope, owner: string) {
  try {
    return await forumAccess(db, { ...s, userId: owner }, true);
  } catch (error) {
    if (error instanceof ForbiddenError || error instanceof NotFoundError) return null;
    throw error;
  }
}

/** The channel's people the rule names, by id or by role; nobody outside the channel. */
async function recipients(db: Database, s: ForumScope, userIds: string[], roleIds: string[]) {
  if (!userIds.length && !roleIds.length) return [];
  const everyone = roleIds.length
    ? (
        await db
          .select({ id: orgRoles.id })
          .from(orgRoles)
          .where(and(eq(orgRoles.orgId, s.orgId), inArray(orgRoles.id, roleIds), eq(orgRoles.kind, "everyone")))
      ).length > 0
    : false;
  const ids = `{${userIds.map((id) => `"${id.replace(/["\\]/g, "")}"`).join(",")}}`;
  const roles = `{${roleIds.join(",")}}`;
  const rows = await db
    .select({ userId: channelMembers.userId })
    .from(channelMembers)
    .where(
      and(
        eq(channelMembers.orgId, s.orgId),
        eq(channelMembers.channelId, s.channelId),
        isNotNull(channelMembers.userId),
        everyone
          ? undefined
          : sql`(${channelMembers.userId} = any(${ids}::text[]) or exists (select 1 from ${organizationMemberRoles} r
              where r.org_id = ${s.orgId}::uuid and r.user_id = ${channelMembers.userId}
                and r.role_id = any(${roles}::uuid[])))`,
      ),
    );
  return [...new Set(rows.flatMap((r) => (r.userId ? [r.userId] : [])))];
}

/**
 * What the channel's rules do about one event: who is notified and which agent is assigned. Runs with the authority
 * of the manager who last saved the rules; rules lose it with their management. Writes the throttle and the agent on
 * `alert`. Only the integration's events call it: no message, agent's or person's, runs a rule.
 */
export async function planAlertRules(db: Database, s: ForumScope, alert: AlertMeta, event: AlertEvent, now: Date) {
  const none = { userIds: [] as string[], agentId: null as string | null };
  const { settings, owner } = await alertConfig(db, s);
  const matches = matchAlertRules(settings, alert, event);
  if (!owner || !matches.length) return none;
  const authority = await ruleOwner(db, s, owner);
  if (!authority?.canManage || authority.channel.layout !== "alerts") return none;
  let notifying = matches.flatMap((r) => (r.action.type === "notify" ? [r.action] : []));
  if (event === "repeated" && notifying.length) {
    const last = alert.repeatNotifiedAt ? Date.parse(alert.repeatNotifiedAt) : Number.NaN;
    if (now.getTime() - last < ALERT_REPEAT_THROTTLE_MS) notifying = [];
    else alert.repeatNotifiedAt = now.toISOString();
  }
  const userIds = await recipients(
    db,
    s,
    notifying.flatMap((a) => a.userIds),
    notifying.flatMap((a) => a.roleIds),
  );
  let agentId: string | null = null;
  // One agent per alert, and only where the channel lets rules assign agents and the rules' owner may call agents.
  if (settings.agentRules && authority.canCall && !alert.agentId)
    for (const rule of matches) {
      if (rule.action.type !== "agent") continue;
      if (await agentHandle(db, s, rule.action.agentId)) {
        agentId = rule.action.agentId;
        alert.agentId = agentId;
        break;
      }
    }
  return { userIds, agentId };
}

export interface AlertResult {
  alert_id: string | null;
  channel_id: string;
  status: AlertMeta["state"] | null;
  count: number;
  resolved: boolean;
}

const digestOf = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const result = (channelId: string, id: string | null, alert?: AlertMeta): AlertResult => ({
  alert_id: id,
  channel_id: channelId,
  status: alert?.state ?? null,
  count: alert?.count ?? 0,
  resolved: alert?.state === "resolved",
});

/**
 * An integration's alert, one row per key (ADR 0308). No `status`: a one-off event. `firing`: a new key opens an
 * alert, an open one counts a repeat in place, a resolved one reopens. `resolved`: resolves it; an unknown key changes
 * nothing. A retry (same digest and `occurred_at`) changes nothing either. Its words route to no agent and mention
 * nobody; only a rule notifies or assigns an agent.
 */
export async function upsertAlert(
  deps: TrafficDeps & { now?: () => Date },
  p: IntegrationPrincipal,
  channelId: string,
  key: string,
  raw: AlertUpsert,
): Promise<AlertResult> {
  if (!p.channels.get(channelId)?.canPost)
    throw new ForbiddenError("This app can't post in that channel", "integration.channel_post");
  const parsed = AlertUpsertSchema.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Invalid alert");
  const input = parsed.data;
  const clean = (v: string) => v.replace(HIDDEN_TEXT, "").trim();
  const title = clean(input.title);
  const body = clean(input.content);
  if (!title || !body || body.length > INTEGRATION_LIMITS.text) throw new ValidationError("Invalid alert length");
  const source = input.source ? clean(input.source).slice(0, 60) || null : null;
  const externalUrl = input.external_url ?? null;
  const occurredAt = input.occurred_at ?? null;
  const digest = digestOf([title, body, input.severity, input.status ?? null, source, externalUrl, occurredAt]);
  const now = deps.now?.() ?? new Date();
  const at = now.toISOString();
  const scope = { orgId: p.orgId, channelId };
  const app = { id: p.appId, name: p.name, color: p.color };
  const posted: Awaited<ReturnType<typeof insertMessageWithRuns>>[] = [];
  let updated: MessageView | undefined;
  let notice: { id: string; event: AlertEvent; alert: AlertMeta; title: string; userIds: string[] } | undefined;
  const out = await deps.db.transaction(async (tx) => {
    const [channel] = await tx
      .select({ id: channels.id })
      .from(channels)
      .where(
        and(
          eq(channels.orgId, p.orgId),
          eq(channels.id, channelId),
          eq(channels.layout, "alerts"),
          eq(channels.kind, "channel"),
          isNull(channels.archivedAt),
        ),
      );
    if (!channel) throw new NotFoundError();
    const claimed = await claimImport(tx, p, channelId, `alert:${key}`);
    // The assigned agent is asked in the alert's thread, as forum automation asks one (ADR 0295).
    const askAgent = async (id: string, event: AlertEvent, agentId: string) => {
      await consumeIntegration(
        deps.rateLimiter,
        p.appId,
        [
          ["pm", INTEGRATION_RATE.postsMinute],
          ["pt", INTEGRATION_RATE.posts10Min],
        ],
        tx,
      );
      posted.push(
        await insertMessageWithRuns(
          tx,
          {
            ...scope,
            threadId: id,
            author: { type: "app", appId: p.appId },
            origin: "integration",
            body: `Alert automation (${event}): look at this alert and report what you find in this thread.`,
            forumAgents: [agentId],
            meta: { app, readOutside: true, alertAutomation: true },
          },
          { startRuns: true, handled: true, mentions: NO_MENTIONS },
        ),
      );
    };
    if (!claimed.id) {
      if (input.status === "resolved") return result(channelId, null);
      const alert: AlertMeta = {
        key,
        severity: input.severity,
        source,
        state: input.status === "firing" ? "firing" : "event",
        count: 1,
        firstAt: at,
        lastAt: at,
        occurredAt,
        externalUrl,
        history: [{ at, event: "fired", count: 1 }],
        digest,
      };
      const post: ForumPost = { ...newForumPost({ title, content: body }), externalUrl: externalUrl ?? undefined };
      if (!externalUrl) delete post.externalUrl;
      if (
        input.status === undefined &&
        input.severity === "info" &&
        (await alertConfig(tx, scope)).settings.autoResolveInfo
      ) {
        alert.state = "resolved";
        post.status = "resolved";
        alert.history = [...alert.history, { at, event: "resolved", count: 1 }];
      }
      await consumeIntegration(
        deps.rateLimiter,
        p.appId,
        [
          ["pm", INTEGRATION_RATE.postsMinute],
          ["pt", INTEGRATION_RATE.posts10Min],
        ],
        tx,
      );
      const saved = await insertMessageWithRuns(
        tx,
        {
          ...scope,
          threadId: null,
          author: { type: "app", appId: p.appId },
          origin: "integration",
          body,
          meta: { app, readOutside: true, forum: post, alert },
        },
        { startRuns: false, deliver: false, handled: true, mentions: NO_MENTIONS },
      );
      posted.push(saved);
      const id = saved.message.id;
      await claimed.finish(id);
      const plan = await planAlertRules(tx, scope, alert, "fired", now);
      if (plan.agentId) {
        await saveAlert(tx, scope, id, post, alert);
        await askAgent(id, "fired", plan.agentId);
      }
      notice = { id, event: "fired", alert, title, userIds: plan.userIds };
      return result(channelId, id, alert);
    }
    const id = claimed.id;
    let locked: Awaited<ReturnType<typeof lockForumPost>>;
    try {
      locked = await lockForumPost(tx, scope, id);
    } catch (error) {
      // A moderator deleted it: never recreated; resolving it is still no error.
      if (error instanceof NotFoundError && input.status === "resolved") return result(channelId, null);
      throw error;
    }
    const { root, post } = locked;
    const before = root.meta.alert as AlertMeta | undefined;
    if (root.authorType !== "app" || appAuthorOf(root.meta)?.id !== p.appId || before?.key !== key)
      throw new NotFoundError();
    const alert: AlertMeta = structuredClone(before);
    if (alert.digest === digest && occurredAt) return result(channelId, id, alert);
    const closed = alert.state === "resolved" || post.status === "resolved";
    let event: AlertEvent | null;
    if (input.status === "resolved") {
      event = closed ? null : "resolved";
      alert.state = "resolved";
      post.status = "resolved";
    } else if (input.status === "firing" && closed) {
      event = "reopened";
      alert.state = "firing";
      alert.count += 1;
      post.status = "open";
      post.solutionId = null;
    } else {
      event = "repeated";
      alert.count += 1;
      if (input.status === "firing") alert.state = "firing";
    }
    if (event === "resolved" || event === "reopened")
      alert.history = [...alert.history, { at, event, count: alert.count }].slice(-ALERT_HISTORY_MAX);
    alert.severity = input.severity;
    alert.source = source;
    alert.externalUrl = externalUrl;
    alert.lastAt = at;
    alert.occurredAt = occurredAt ?? alert.occurredAt;
    alert.digest = digest;
    post.title = title;
    if (externalUrl) post.externalUrl = externalUrl;
    else delete post.externalUrl;
    const plan = event ? await planAlertRules(tx, scope, alert, event, now) : null;
    updated = await saveAlert(tx, scope, id, post, alert, body);
    if (event && plan?.agentId) await askAgent(id, event, plan.agentId);
    if (event && plan?.userIds.length) notice = { id, event, alert, title, userIds: plan.userIds };
    return result(channelId, id, alert);
  });
  if (updated) await publishMessageCreated(deps.pubsub, updated, { activity: false });
  for (const item of posted) await announceAppPost(deps, p, item);
  if (notice?.userIds.length) {
    const { id, event, alert } = notice;
    await notify(
      { db: deps.db, pubsub: deps.pubsub },
      {
        orgId: p.orgId,
        userIds: notice.userIds,
        kind: "alert",
        // Once per alert and transition: a retried job, or the same transition twice, notifies once.
        groupKey: `alert:${id}:${event}:${alert.count}`,
        actor: null,
        source: { channelId, threadId: id, messageId: id, label: notice.title },
        latest: {
          title: notice.title,
          text: notificationSnippet(body),
          reason: alert.severity,
          statusTo: event,
        },
      },
    ).catch(() => []);
  }
  return out;
}

async function saveAlert(db: Database, s: ForumScope, id: string, post: ForumPost, alert: AlertMeta, body?: string) {
  const [row] = await db
    .update(messages)
    .set({
      meta: sql`${messages.meta} || jsonb_build_object('forum', ${JSON.stringify(post)}::jsonb, 'alert', ${JSON.stringify(alert)}::jsonb)`,
      ...(body !== undefined ? { body } : {}),
    })
    .where(
      and(
        eq(messages.orgId, s.orgId),
        eq(messages.channelId, s.channelId),
        eq(messages.id, id),
        isNull(messages.deletedAt),
      ),
    )
    .returning();
  if (!row) throw new NotFoundError();
  await enqueueIndex(db, { orgId: s.orgId, kind: "message", sourceId: id });
  return messageView(row);
}
