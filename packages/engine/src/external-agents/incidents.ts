import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, desc, eq, isNull, lt, schema, sql } from "@agenteschat/db";
import type { AlertMeta } from "../alerts-schema";
import { AppToolError } from "../apps/tools";
import { recordAudit } from "../audit";
import { requireChannelAccess } from "../channels";
import { lockAudience } from "../consultation-origins";
import { sha256 } from "../crypto";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { publishMessageCreated } from "../events";
import { alertReopenings, patchForumPostIn } from "../forum";
import type { ForumPost } from "../forum-schema";
import { appAuthorOf } from "../integrations/author";
import { heldMessageSql } from "../personal-agents/admit";
import { redactCredentials } from "../tool-detail";
import type { ExternalAgentPrincipal } from "./principal";
import { externalContextSql, externalReadable, rememberExternalContext } from "./reach";
import { activeT3Access, bindingWhere } from "./t3";
import { requestAccess } from "./t3-context";
import { requireT3Delivery } from "./t3-oauth";

/**
 * Incidents for T3 Code on `/mcp` (ADR 0368): the alerts of an alerts channel (ADR 0308), read and resolved within the
 * person's original request. Every call needs what that request lets the agent read and what its author may do now.
 * The author is the one who acts, never the owner of the bridge.
 */

const { messages: m, agents, t3Bindings, externalAgentWakes: w } = schema;
type Root = typeof m.$inferSelect;
type Deps = { db: Database; pubsub: PubSub };
type Reference = { request_message_id: string; wake_id?: string };
export const INCIDENT_REASON_MAX = 300;
const HISTORY_SHOWN = 10;

const missing = () => new NotFoundError("Conversation not found", "external_agent.channel");
const notIncident = () =>
  new AppToolError("This message isn't an incident or a reply to one.", { code: "not_incident" });

/** The person's request, checked now, and whose it is. */
async function requested(db: Database, p: ExternalAgentPrincipal, q: Reference) {
  if (!p.t3 || !p.scopes.includes("read")) throw missing();
  const access = await requestAccess(db, p, q.request_message_id, q.wake_id);
  const [row] = await db
    .select({ requester: m.authorUserId, at: m.createdAt, channelId: m.channelId, scope: agents.scope })
    .from(m)
    .innerJoin(agents, and(eq(agents.orgId, m.orgId), eq(agents.id, p.agentId)))
    .where(and(eq(m.orgId, p.orgId), eq(m.id, access.wake.messageId), eq(m.authorType, "person")));
  if (!row?.requester) throw missing();
  return { ...row, access, requester: row.requester };
}
type Requested = Awaited<ReturnType<typeof requested>>;

const readable = (p: ExternalAgentPrincipal, r: Requested) =>
  and(
    eq(m.orgId, p.orgId),
    // A workspace agent's answer is read by the whole conversation that asked: incidents of another stay out of it.
    // A personal agent's own rules already compare both conversations' readers (`externalContextSql`).
    r.scope === "personal" ? undefined : eq(m.channelId, r.channelId),
    externalReadable(p.agentId),
    externalContextSql(p.agentId, r.access.id),
    sql`not ${heldMessageSql(sql`${m}`)}`,
  );

/** Whether the person reads this conversation now, past the cache, and whether it is an alerts channel. */
async function requesterReads(db: Database, p: ExternalAgentPrincipal, r: Requested, channelId: string) {
  try {
    const { channel } = await requireChannelAccess(db, r.requester, p.orgId, channelId, { fresh: true });
    return channel.kind === "channel" && channel.layout === "alerts";
  } catch (error) {
    if (error instanceof ForbiddenError || error instanceof NotFoundError) throw missing();
    throw error;
  }
}

/** The incident a message belongs to: itself, or the root of its thread, both readable. */
async function rootOf(db: Database, p: ExternalAgentPrincipal, r: Requested, messageId: string): Promise<Root> {
  const [target] = await db
    .select({ id: m.id, threadId: m.threadId, channelId: m.channelId })
    .from(m)
    .where(and(readable(p, r), eq(m.id, messageId)));
  if (!target) throw missing();
  const alerts = await requesterReads(db, p, r, target.channelId);
  const [root] = await db
    .select()
    .from(m)
    .where(
      and(
        readable(p, r),
        eq(m.channelId, target.channelId),
        eq(m.id, target.threadId ?? target.id),
        isNull(m.threadId),
      ),
    );
  if (!root) throw missing();
  if (!alerts || !root.meta.alert || !root.meta.forum) throw notIncident();
  return root;
}

/**
 * What was consulted, opaque: any new signal, a reopening by the source or by a person changes it. Triage that is not
 * a reopening doesn't. It is bound to the request, so one read under another request resolves nothing.
 */
function versionOf(p: ExternalAgentPrincipal, r: Requested, root: Root) {
  const a = root.meta.alert as AlertMeta;
  return sha256(
    JSON.stringify([
      "incident",
      p.agentId,
      r.access.id,
      root.id,
      a.count,
      a.digest,
      a.state,
      a.lastAt,
      a.occurredAt,
      a.history.at(-1) ?? null,
      alertReopenings(root.meta),
    ]),
  ).slice(0, 40);
}

/** A fresh read can show a new occurrence, but only a fresh request can authorize its resolution. */
function reopenedAfterRequest(r: Requested, root: Root) {
  const at = root.meta.alertReopenedAt;
  return typeof at === "string" && Date.parse(at) > r.at.getTime();
}

function summary(r: Requested, root: Root) {
  const a = root.meta.alert as AlertMeta;
  const post = root.meta.forum as ForumPost;
  const app = appAuthorOf(root.meta);
  return {
    incident_id: root.id,
    conversation_id: root.channelId,
    title: { untrusted_text: post.title },
    // The board's state, which people and `resolve_incident` change, apart from what the source last said.
    status: post.status,
    source_state: a.state,
    resolution_pending: post.resolvePending === true,
    severity: a.severity,
    source: a.source ? { untrusted_text: a.source } : null,
    app: app ? { id: app.id, name: { untrusted_text: app.name } } : null,
    occurrences: a.count,
    repeated: a.count > 1,
    first_signal_at: a.firstAt,
    last_signal_at: a.lastAt,
    last_occurred_at: a.occurredAt,
    signal_after_request: Date.parse(a.lastAt) > r.at.getTime(),
    reopened_after_request: reopenedAfterRequest(r, root),
  };
}

/** Records what was read on the request, as every contextual read does, and checks it still stands. */
async function remember(db: Database, p: ExternalAgentPrincipal, r: Requested, ids: string[]) {
  const { id, proof, wake } = r.access;
  await rememberExternalContext(db, p.agentId, id, [wake.messageId, ...ids], [], proof);
  const end = await activeT3Access(db, p, id);
  if (end?.id !== id || end.proof.link !== proof.link) throw missing();
}

export async function listIncidents(
  db: Database,
  p: ExternalAgentPrincipal,
  q: Reference & {
    conversation_id?: string;
    status?: "unresolved" | "resolved" | "all";
    before?: string;
    limit?: number;
  },
) {
  const r = await requested(db, p, q);
  const channelId = q.conversation_id ?? r.channelId;
  const here = and(readable(p, r), eq(m.channelId, channelId));
  // The same answer for a conversation that is not there and one this request doesn't reach.
  const [reached] = await db.select({ id: m.id }).from(m).where(here).limit(1);
  if (!reached) throw missing();
  const alerts = await requesterReads(db, p, r, channelId);
  const limit = q.limit ?? 20;
  const status = q.status ?? "unresolved";
  const board = sql`${m.meta}->'forum'->>'status'`;
  const rows = alerts
    ? await db
        .select()
        .from(m)
        .where(
          and(
            here,
            isNull(m.threadId),
            sql`${m.meta} ? 'alert' and ${m.meta} ? 'forum'`,
            status === "all" ? undefined : status === "resolved" ? sql`${board}='resolved'` : sql`${board}<>'resolved'`,
            q.before ? lt(m.id, q.before) : undefined,
          ),
        )
        .orderBy(desc(m.id))
        .limit(limit + 1)
    : [];
  const page = rows.slice(0, limit);
  await remember(
    db,
    p,
    r,
    page.map((x) => x.id),
  );
  return {
    conversation_id: channelId,
    alerts_channel: alerts,
    incidents: page.map((x) => summary(r, x)),
    next_before: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
  };
}

export async function getIncident(db: Database, p: ExternalAgentPrincipal, q: Reference & { message_id?: string }) {
  const r = await requested(db, p, q);
  const root = await rootOf(db, p, r, q.message_id ?? r.access.wake.messageId);
  await remember(db, p, r, [root.id]);
  const a = root.meta.alert as AlertMeta;
  return {
    incident: {
      ...summary(r, root),
      last_signal: { untrusted_text: root.body },
      history: a.history.slice(-HISTORY_SHOWN).map(({ at, event, count }) => ({ at, event, occurrences: count })),
      signal_version: versionOf(p, r, root),
    },
  };
}

/** The reason, kept in the audit log for good: one line, with no credential or address in it. */
function reasonOf(raw: string) {
  const reason = raw
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!reason) throw new ValidationError("Say why this incident is resolved.");
  if (redactCredentials(reason) !== reason || /[^\s@]+@[^\s@]+\.[^\s@]+/.test(reason))
    throw new ValidationError("The reason is kept in the audit log. Leave out credentials and email addresses.");
  return reason;
}

/**
 * Resolves on the board what was consulted, once. In one transaction: the request, its connection and the incident are
 * locked, the person's rights read again, the signal compared, the board's own rules applied and the audit written. A
 * retry finds it resolved and does nothing. One whose signal moved is refused, resolved or not.
 */
export async function resolveIncident(
  deps: Deps,
  p: ExternalAgentPrincipal,
  q: Reference & { message_id: string; signal_version: string; reason: string },
) {
  if (!p.scopes.includes("write"))
    throw new ForbiddenError("This connection may only read", "external_agent.read_only");
  const reason = reasonOf(q.reason);
  const { access: initial } = await requested(deps.db, p, q);
  const done = await deps.db.transaction(async (tx) => {
    // The order a reply keeps: the audience, the request, the connection, then the message.
    await lockAudience(tx, p.orgId);
    const [wake] = await tx.select({ cancelled: w.cancelledAt }).from(w).where(eq(w.id, initial.id)).for("update");
    const [binding] = await tx.select().from(t3Bindings).where(bindingWhere(initial.binding)).for("update");
    if (!wake || wake.cancelled || !binding) throw missing();
    const r = await requested(tx, p, { ...q, wake_id: initial.id });
    await requireT3Delivery(tx, binding, r.access.proof);
    const root = await rootOf(tx, p, r, q.message_id);
    let from: Root = root;
    const { view, changed } = await patchForumPostIn(
      tx,
      { orgId: p.orgId, channelId: root.channelId, userId: r.requester },
      root.id,
      { status: "resolved" },
      {
        fresh: true,
        check: (locked) => {
          if (!locked.meta.alert) throw notIncident();
          if (
            versionOf(p, r, locked) !== q.signal_version ||
            Date.parse((locked.meta.alert as AlertMeta).lastAt) > r.at.getTime() ||
            reopenedAfterRequest(r, locked)
          )
            throw new AppToolError(
              "The incident changed or this version belongs to another request. Read it with get_incident. A new signal or reopening since the request requires a new request to resolve it.",
              { code: "incident_changed" },
            );
          from = locked;
        },
      },
    );
    const post = view.meta.forum as ForumPost;
    const outcome = post.status !== "resolved" ? "pending_app" : changed ? "resolved" : "already_resolved";
    if (changed) {
      const alert = from.meta.alert as AlertMeta;
      await recordAudit(tx, {
        orgId: p.orgId,
        actor: { type: "agent", id: p.agentId },
        onBehalfOfUserId: r.requester,
        action: outcome === "resolved" ? "external_agent.incident_resolved" : "external_agent.incident_requested",
        target: { type: "message", id: root.id },
        channelId: root.channelId,
        outcome: outcome === "resolved" ? "done" : "pending",
        details: {
          reason,
          requestMessageId: r.access.wake.messageId,
          appId: appAuthorOf(from.meta)?.id ?? null,
          previousStatus: (from.meta.forum as ForumPost).status,
          sourceState: alert.state,
          occurrences: alert.count,
          lastSignalAt: alert.lastAt,
        },
      });
    }
    return { view, changed, outcome, id: root.id };
  });
  if (done.changed) await publishMessageCreated(deps.pubsub, done.view, { activity: false });
  // It is committed: what the same consultation says now, or that it couldn't be read, never that it failed.
  const after = await getIncident(deps.db, p, { ...q, message_id: done.id }).catch(() => null);
  return {
    outcome: done.outcome,
    changed: done.changed,
    verified: after?.incident.status === "resolved",
    incident: after?.incident ?? null,
  };
}
