import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, inArray, isNull, rowsOf, schema, sql } from "@agenteschat/db";
import { rebaseQuotedPassages } from "@agenteschat/ui/markdown";
import { recordAudit } from "./audit";
import { cancelRun } from "./cancel";
import { postRefusal, requireChannelAccess } from "./channels";
import { CONFIDENTIAL_STUB, isConfidential, threadIsConfidential, unsealed } from "./confidential";
import { requireDmWriter } from "./dms";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishChannelEvent, publishMessageRevised } from "./events";
import { forwardedOf } from "./forwarded";
import { deliverLive } from "./live-steer";
import { messageDeliveries } from "./message-deliveries";
import {
  attachmentRefsFor,
  fileIdsOf,
  getMessageFor,
  MAX_MESSAGE_LENGTH,
  messageView,
  parseMentionHandles,
  type QuoteRef,
  replyExcerpt,
} from "./messages";
import { notificationSnippet } from "./notifications";
import { can, getMembership, requireActiveMembership, requireChangePermission } from "./organizations";
import { enqueue } from "./outbox";
import { requirePersonalCardRead, visibleMessageSql } from "./personal-agents/activity";
import { dmParty, mayQuoteSql } from "./quotes-elsewhere";
import { queueOnRun } from "./run-inbox";
import { accountInUse, closedRefusal } from "./standing";

import { commentChanged, githubCommentOf } from "./task-comments";
import { withWikiLinks } from "./wiki-links";

const { messages, receiptPreferences, receiptVersions, messageReceipts, channelMembers, organizationMembers, users } =
  schema;
type Deps = { db: Database; pubsub: PubSub };

export async function messageReceiptSetting(db: Database, userId: string, orgId: string, enabled?: boolean) {
  if (enabled === undefined) await requireActiveMembership(db, userId, orgId);
  else {
    await requireChangePermission(db, userId, orgId, "administrator");
    await db
      .insert(receiptPreferences)
      .values({ orgId, enabled })
      .onConflictDoUpdate({ target: receiptPreferences.orgId, set: { enabled } });
  }
  const [pref] = await db.select().from(receiptPreferences).where(eq(receiptPreferences.orgId, orgId));
  return { enabled: pref?.enabled ?? true };
}

type Ack = { id: string; version: string; read: boolean };
export async function acknowledgeMessages(
  { db, pubsub }: Deps,
  userId: string,
  orgId: string,
  channelId: string,
  acks: Ack[],
) {
  await requireChannelAccess(db, userId, orgId, channelId, { fresh: true });
  if (!acks.length || acks.length > 100) throw new ValidationError("Invalid receipt batch");
  const input = JSON.stringify(acks);
  const changed = rowsOf<{ message_id: string }>(
    await db.execute(sql`
    with requested as (
      select id,version,bool_or(read) as seen from jsonb_to_recordset(${input}::jsonb)
        as x(id uuid,version timestamptz,read boolean) group by id,version
    )
    insert into message_receipts(org_id,message_id,version,user_id,read_at)
    select m.org_id,m.id,v.version,${userId},case when x.seen then now() end
      from messages m join requested x on x.id=m.id
      join message_versions v on v.org_id=m.org_id and v.message_id=m.id and v.version=x.version
      where m.org_id=${orgId}::uuid and m.channel_id=${channelId}::uuid and m.deleted_at is null
      and m.author_user_id is distinct from ${userId} and m.audience is null
      and ${userId}=any(v.readers) and date_trunc('milliseconds',coalesce(m.edited_at,m.created_at))=x.version
      and not exists(select 1 from receipt_preferences p where p.org_id=m.org_id and not p.enabled)
      and exists(select 1 from ${messages} where ${messages.id}=m.id and ${messages.orgId}=m.org_id and ${visibleMessageSql(userId)})
      order by m.id
    on conflict(org_id,message_id,version,user_id) do update set read_at=excluded.read_at
    where message_receipts.read_at is null and excluded.read_at is not null returning message_id`),
  );
  if (changed.length)
    await publishChannelEvent(pubsub, {
      type: "message.receipts",
      channelId,
      messageIds: [...new Set(changed.map((r) => r.message_id))],
    });
}

export async function messageHistory(db: Database, userId: string, orgId: string, id: string) {
  if (!(await getMembership(db, userId, orgId))) throw new NotFoundError("Message not found");
  const message = await getMessageFor(db, orgId, id, userId);
  if (!message || message.deletedAt || message.audience) throw new NotFoundError("Message not found");
  await requireChannelAccess(db, userId, orgId, message.channelId, { fresh: true });
  await requirePersonalCardRead(db, orgId, message, userId);
  const { enabled } = await messageReceiptSetting(db, userId, orgId);
  const versions = await db
    .select()
    .from(receiptVersions)
    .where(
      and(
        eq(receiptVersions.orgId, orgId),
        eq(receiptVersions.messageId, id),
        sql`${userId}=any(${receiptVersions.readers})`,
      ),
    )
    .orderBy(receiptVersions.version);
  const members = enabled
    ? await db
        .select({ id: users.id, name: users.name })
        .from(channelMembers)
        .innerJoin(
          organizationMembers,
          and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, channelMembers.userId)),
        )
        .innerJoin(users, eq(users.id, channelMembers.userId))
        .where(and(accountInUse, eq(channelMembers.orgId, orgId), eq(channelMembers.channelId, message.channelId)))
    : [];
  const receipts = enabled
    ? await db
        .select()
        .from(messageReceipts)
        .where(and(eq(messageReceipts.orgId, orgId), eq(messageReceipts.messageId, id)))
    : [];
  return {
    enabled,
    versions: versions.map((v) => {
      const forVersion = new Map(
        receipts.filter((r) => r.version.getTime() === v.version.getTime()).map((r) => [r.userId, r]),
      );
      const allowed = new Set(v.readers);
      return {
        version: v.version.toISOString(),
        body: v.body,
        attachments: v.attachments,
        readers: members
          .filter((m) => m.id !== message.authorUserId && allowed.has(m.id))
          .map((m) => {
            const r = forVersion.get(m.id);
            return {
              name: m.name,
              userId: m.id,
              deliveredAt: r?.deliveredAt.toISOString() ?? null,
              readAt: r?.readAt?.toISOString() ?? null,
            };
          }),
      };
    }),
  };
}

export async function reviseMessage(
  { db, pubsub }: Deps,
  userId: string,
  orgId: string,
  id: string,
  input: { version: string; body: string; attachments: string[]; notify: boolean },
) {
  // Someone outside the workspace sees the same response for a real id and a missing one.
  if (!(await getMembership(db, userId, orgId))) throw new NotFoundError("Message not found");
  const body = input.body.trim();
  if (body.length > MAX_MESSAGE_LENGTH) throw new ValidationError("Invalid message");
  const stop: string[] = [];
  const steer: string[] = [];
  // Whether the edit changed other messages: a request it called off, a turn it stopped or told.
  let more = false;
  // The DMs whose private replies quote it (ADR 0334).
  let quotedIn: string[] = [];
  const result = await db.transaction(async (tx) => {
    const [m] = await tx
      .select()
      .from(messages)
      .where(and(eq(messages.orgId, orgId), eq(messages.id, id), isNull(messages.deletedAt)))
      .for("update");
    if (!m) throw new NotFoundError("Message not found");
    if (
      m.authorType !== "person" ||
      m.authorUserId !== userId ||
      m.audience ||
      m.meta.voice ||
      m.meta.app ||
      m.meta.integration ||
      // Written on GitHub, it is edited there (ADR 0328).
      githubCommentOf(m.meta)?.way === "in"
    )
      throw new ForbiddenError();
    const { membership, workspace, channel } = await requireChannelAccess(tx, userId, orgId, m.channelId, {
      fresh: true,
    });
    const closed = closedRefusal(membership.standing);
    if (closed) throw closed;
    if (!can(membership, "post")) throw postRefusal(workspace);
    await requireDmWriter(tx, orgId, membership, channel);
    const forwarded = forwardedOf(m.meta);
    if (!body && !input.attachments.length && (!forwarded || forwarded.deleted))
      throw new ValidationError("Invalid message");
    const version = m.editedAt ?? m.createdAt;
    if (version.toISOString() !== input.version)
      throw new ConflictError("Message changed. Reopen it to edit the latest version.", "version_conflict");
    const attachments = fileIdsOf(m.meta);
    const sealed = isConfidential(m.meta) || (await threadIsConfidential(tx, orgId, m.threadId ?? id));
    const prior = unsealed(m).body;
    if (body === prior && JSON.stringify(attachments) === JSON.stringify(input.attachments)) return m;
    const files = input.attachments.length
      ? await attachmentRefsFor(tx, userId, orgId, m.channelId, input.attachments)
      : [];
    const editedAt = new Date(Math.max(Date.now(), version.getTime() + 1));
    const meta = { ...m.meta };
    if (sealed) {
      meta.sealedBody = body;
      meta.confidential = true;
    }
    if (files.length) meta.artifacts = files;
    else delete meta.artifacts;
    // Its quoted passages are where the edit left them: a stale line would lose their way back to what they quote.
    if (Array.isArray(meta.quotes)) meta.quotes = rebaseQuotedPassages(prior, body, meta.quotes as QuoteRef[]);
    const handles = parseMentionHandles(body);
    const people = handles.length
      ? await tx
          .select({ id: organizationMembers.userId })
          .from(organizationMembers)
          .innerJoin(
            channelMembers,
            and(
              eq(channelMembers.orgId, orgId),
              eq(channelMembers.channelId, m.channelId),
              eq(channelMembers.userId, organizationMembers.userId),
            ),
          )
          .where(and(eq(organizationMembers.orgId, orgId), inArray(organizationMembers.handle, handles)))
      : [];
    const agents =
      handles.length && m.mentionedAgentIds.length
        ? await tx
            .select({ id: schema.agents.id })
            .from(schema.agents)
            .where(
              and(
                eq(schema.agents.orgId, orgId),
                inArray(schema.agents.id, m.mentionedAgentIds),
                inArray(schema.agents.handle, handles),
              ),
            )
        : [];
    await tx
      .insert(receiptVersions)
      .values({ orgId, messageId: id, channelId: m.channelId, version, readers: [userId], body: prior, attachments })
      .onConflictDoUpdate({
        target: [receiptVersions.orgId, receiptVersions.messageId, receiptVersions.version],
        set: { body: prior, attachments },
      });
    const [saved] = await tx
      .update(messages)
      .set({
        body: sealed ? CONFIDENTIAL_STUB : body,
        meta,
        editedAt,
        mentionedUserIds: people.map((p) => p.id),
        mentionedAgentIds: agents.map((a) => a.id),
      })
      .where(and(eq(messages.orgId, orgId), eq(messages.id, id)))
      .returning();
    // A quote may now name different words. Keep attributed passages intact, refresh only the automatic excerpt.
    const snippet = sealed ? "" : notificationSnippet(body);
    const quoting = await tx
      .update(messages)
      .set({
        meta: sql`jsonb_set(${messages.meta},'{replyTo,excerpt}',to_jsonb(${sealed ? "" : replyExcerpt(body)}::text))`,
      })
      .where(
        and(
          eq(messages.orgId, orgId),
          mayQuoteSql({ orgId, channelId: m.channelId, parties: dmParty(m), since: m.createdAt }),
          sql`${messages.meta}->'replyTo'->>'messageId'=${id}`,
        ),
      )
      .returning({ channelId: messages.channelId });
    quotedIn = [...new Set(quoting.map((q) => q.channelId))].filter((c) => c !== m.channelId);
    const n = schema.notifications;
    await tx
      .update(n)
      .set({
        latest: sql`(${n.latest}-'meta')
       || case when ${n.latest} ? 'text' then jsonb_build_object('text',${snippet}::text) else '{}'::jsonb end
       || case when ${n.latest} ? 'quote' then jsonb_build_object('quote',left(${snippet}::text,140)) else '{}'::jsonb end`,
        updatedAt: editedAt,
      })
      .where(and(eq(n.orgId, orgId), sql`coalesce(${n.latest}->>'messageId',${n.source}->>'messageId')=${id}`));
    // No fresh dispatch on edit. Signal a correction to the same live turn only if the
    // invocation still holds. A paused turn must never resume a superseded approval.
    const runs = schema.agentRuns;
    // A follow-up can be folded into a different trigger's run. Remove it from that run's
    // queues before hand-off can mistake a withdrawn mention for an ordinary thread reply.
    const withdrawnAgents = m.mentionedAgentIds.filter((id) => !agents.some((a) => a.id === id));
    if (withdrawnAgents.length)
      await tx
        .update(runs)
        .set({
          pendingMessageIds: sql`array_remove(${runs.pendingMessageIds}, ${id}::uuid)`,
          afterMessageIds: sql`array_remove(${runs.afterMessageIds}, ${id}::uuid)`,
        })
        .where(
          and(
            eq(runs.orgId, orgId),
            eq(runs.channelId, m.channelId),
            inArray(runs.agentId, withdrawnAgents),
            inArray(runs.status, ["queued", "running", "waiting_approval", "waiting_input"]),
            sql`(${id}::uuid = any(${runs.pendingMessageIds}) or ${id}::uuid = any(${runs.afterMessageIds}))`,
          ),
        );
    const affected = await tx
      .select({ id: runs.id, agent: runs.agentId, status: runs.status })
      .from(runs)
      .where(
        and(
          eq(runs.orgId, orgId),
          eq(runs.channelId, m.channelId),
          eq(runs.triggerMessageId, id),
          inArray(runs.status, ["queued", "running", "waiting_approval", "waiting_input"]),
        ),
      )
      .for("update");
    for (const run of affected) {
      const withdrawn = withdrawnAgents.includes(run.agent);
      if (withdrawn || run.status === "waiting_approval" || run.status === "waiting_input") stop.push(run.id);
      else if (run.status === "running") {
        if (await queueOnRun(tx, run.id, id)) steer.push(run.id);
        else stop.push(run.id);
      }
    }
    const calledOff = await tx
      .update(schema.approvals)
      .set({ status: "canceled", decidedAt: editedAt, decidedByUserId: userId })
      .where(
        and(
          eq(schema.approvals.orgId, orgId),
          eq(schema.approvals.status, "pending"),
          inArray(
            schema.approvals.runId,
            tx
              .select({ id: schema.agentRuns.id })
              .from(schema.agentRuns)
              .where(and(eq(schema.agentRuns.orgId, orgId), eq(schema.agentRuns.triggerMessageId, id))),
          ),
        ),
      )
      .returning({ id: schema.approvals.id });
    const expiredOperations = await tx
      .update(schema.agentHubOperations)
      .set({ state: "expired", updatedAt: editedAt, payload: null })
      .where(
        and(
          eq(schema.agentHubOperations.orgId, orgId),
          eq(schema.agentHubOperations.messageId, id),
          inArray(schema.agentHubOperations.state, ["pending_approval", "ready"]),
        ),
      )
      .returning({ id: schema.agentHubOperations.operationId });
    const expiredCards = await tx
      .update(schema.externalApprovals)
      .set({ status: "expired" })
      .where(
        and(
          eq(schema.externalApprovals.orgId, orgId),
          eq(schema.externalApprovals.sourceMessageId, id),
          inArray(schema.externalApprovals.status, ["pending", "approved"]),
        ),
      )
      .returning({ id: schema.externalApprovals.messageId });
    if (expiredCards.length)
      await tx
        .update(messages)
        .set({
          meta: sql`jsonb_set(jsonb_set(${messages.meta},'{approval,status}','"expired"'::jsonb),'{approval,preview}','""'::jsonb)`,
        })
        .where(
          and(
            eq(messages.orgId, orgId),
            inArray(
              messages.id,
              expiredCards.map((c) => c.id),
            ),
            isNull(messages.deletedAt),
          ),
        );
    await tx
      .delete(schema.searchDocuments)
      .where(and(eq(schema.searchDocuments.orgId, orgId), eq(schema.searchDocuments.sourceId, id)));
    await enqueue(tx, { kind: "search.index", orgId, payload: { kind: "message", sourceId: id } });
    if (m.meta.githubComment) await commentChanged(tx, orgId, id, "edited");
    if (input.notify && !sealed)
      await enqueue(tx, { kind: "notifications.message", orgId, payload: { messageId: id } });
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: userId },
      action: "message.edited",
      target: { type: "message", id },
      channelId: m.channelId,
    });
    if (!saved) throw new NotFoundError("Message not found");
    more = [affected, calledOff, expiredOperations, expiredCards].some((changed) => changed.length > 0);
    return saved;
  });
  // Runs may have finished concurrently. Neither outcome should retry the committed edit.
  await Promise.allSettled([
    ...stop.map((runId) => cancelRun({ db, pubsub }, userId, orgId, runId, { chain: true, tell: false })),
    ...steer.map((runId) =>
      deliverLive({ db, pubsub }, { id: runId, status: "running" }, { messageId: id, urgent: true }),
    ),
  ]);
  // As its other publishers make it: with the pages its words link to.
  const [view] = (await withWikiLinks(db, orgId, [messageView(result)])) as [ReturnType<typeof messageView>];
  await publishMessageRevised(pubsub, view, {
    excerpt: isConfidential(result.meta) ? "" : replyExcerpt(result.body),
    more,
  });
  // They read again, told nothing of where it was edited.
  for (const channelId of quotedIn) await publishChannelEvent(pubsub, { type: "message.revised", channelId });
  return view;
}

/** Puts on each of these messages how far it got, for the person who reads them (`messageDeliveries`). */
export async function addReceiptSummaries(
  db: Database,
  userId: string,
  orgId: string,
  list: ReturnType<typeof messageView>[],
) {
  const ids = list.filter((m) => !m.deletedAt && m.author.type === "person").map((m) => m.id);
  putDeliveries(list, await messageDeliveries(db, orgId, ids, userId));
}

/** `addReceiptSummaries`, from what `messageDeliveries` answered while the messages themselves were being read. */
export function putDeliveries(
  list: ReturnType<typeof messageView>[],
  deliveries: Awaited<ReturnType<typeof messageDeliveries>>,
) {
  const byId = new Map(deliveries.map((r) => [r.id, r.delivery]));
  for (const m of list) {
    const delivery = byId.get(m.id);
    if (delivery) m.delivery = delivery;
  }
}
