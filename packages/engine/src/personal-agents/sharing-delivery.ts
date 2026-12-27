import { createHash } from "node:crypto";
import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, gt, rowsOf, schema, sql } from "@agenteschat/db";
import { loadStrings } from "@agenteschat/i18n/load";
import { recordAudit } from "../audit";
import { requireChannelAccess } from "../channels";
import { threadIsConfidential } from "../confidential";
import { ForbiddenError, NotFoundError } from "../errors";
import { publishChannelEvent } from "../events";
import { insertMessage, type PostedMessage } from "../messages";
import { can, requireActiveMembership } from "../organizations";
import { personLocale } from "../requester";
import { redactCredentials, scrubSignIns } from "../tool-detail";
import { accessWithNeeds, freshGrantedKeys, isAllowed } from "../tools/scopes";
import { heldAnswerPlace } from "./held-reply";
import { personalPostRefusal } from "./posting";
import { audienceOfAnchors, audienceWidened, lockAudience, storedAudience } from "./reach";
import { type SharingSource, sharingDestination, sharingRules } from "./sharing";

const { sharingDecisions: decisions, sharingSources: sources, agentRuns: runs } = schema;
type Run = Pick<typeof runs.$inferSelect, "id" | "orgId" | "agentId" | "channelId" | "hop" | "threadRootId">;
type Request = typeof decisions.$inferSelect;
const digest = (body: string) => createHash("sha256").update(body).digest("hex");
const sameReaders = (a: string[], b: string[]) => a.length === b.length && !audienceWidened(a, b);
const activePreviews = (orgId: string, owner: string) =>
  and(
    eq(decisions.orgId, orgId),
    eq(decisions.ownerId, owner),
    eq(decisions.status, "pending"),
    gt(decisions.expiresAt, new Date()),
  );

// Lock order for replies and decisions: workspace audience, run, request. No client-provided
// recipient, source, message body, channel or run enters this decision.
async function checkSharingDelivery(tx: Executor, run: Run, threadId: string | null) {
  const { orgId, agentId, channelId } = run;
  // Source attribution also locks this row. Read its ledger only after acquiring the same lock.
  await tx.execute(sql`select id from agent_runs where org_id=${orgId}::uuid and id=${run.id}::uuid for update`);
  const [record] = await tx
    .select()
    .from(sources)
    .where(and(eq(sources.orgId, orgId), eq(sources.agentId, agentId), eq(sources.runId, run.id)));
  if (!record) return null;
  const [invocation] = rowsOf<{ owner: string; name: string }>(
    await tx.execute(sql`
 select a.owner_user_id as owner,c.name from agent_runs r
 join agents a on a.id=r.agent_id and a.org_id=r.org_id
 join channels c on c.id=r.channel_id and c.org_id=r.org_id
 join messages m on m.id=r.trigger_message_id and m.org_id=r.org_id and m.channel_id=r.channel_id
 where r.org_id=${orgId}::uuid and r.agent_id=${agentId}::uuid and r.id=${run.id}::uuid and r.channel_id=${channelId}::uuid
 and c.kind='channel' and c.archived_at is null and not a.external and a.scope='personal'
 and a.archived_at is null and a.deleted_at is null and a.admin_hold_at is null
 and r.status in ('running','done') and r.trigger='mention' and m.author_type='person'
 and m.author_user_id=a.owner_user_id and r.agent_id=any(m.mentioned_agent_ids) and m.deleted_at is null
 and coalesce(m.thread_id,m.id)=r.thread_root_id and r.thread_root_id=${run.threadRootId}::uuid for update of r`),
  );
  if (
    !invocation ||
    (threadId !== null && threadId !== run.threadRootId) ||
    (!threadId && run.threadRootId !== (await sharingTriggerId(tx, run))) ||
    (await threadIsConfidential(tx, orgId, run.threadRootId))
  )
    throw new ForbiddenError();
  const { owner, name } = invocation;
  const { membership } = await requireChannelAccess(tx as Database, owner, orgId, channelId, { fresh: true });
  const held = await storedAudience(tx, orgId, run.id);
  if (
    !held?.includes(owner) ||
    !can(membership, "talk_to_agents") ||
    (await personalPostRefusal(tx, { orgId, agentId, channelId }))
  )
    throw new ForbiddenError();
  const readers = await audienceOfAnchors(tx, orgId, [channelId]);
  const rules = await sharingRules(tx, run);
  const keys = await freshGrantedKeys(tx, orgId, agentId);
  let configurationLimit: "private" | "ask" | "channel" = "channel";
  const paths: string[][] = [];
  for (const encoded of record.sources) {
    const source = JSON.parse(encoded) as SharingSource;
    if (source.configuration) {
      const { deliveryPolicy } = await import("../configuration/runtime");
      const check = await deliveryPolicy(tx, run, owner, source.configuration);
      if (check === "private" || configurationLimit === "channel") configurationLimit = check;
    }
    if (!isAllowed(accessWithNeeds(keys, source).state)) throw new ForbiddenError();
    if (source.connectionId) {
      const [ok] = rowsOf<{ id: string }>(
        await tx.execute(
          sql`select id from connector_connections where org_id=${orgId}::uuid and id=${source.connectionId}::uuid and owner_user_id=${owner} and status='active' and revoked_at is null for share`,
        ),
      );
      if (!ok) throw new ForbiddenError();
    }
    paths.push(source.path);
  }
  const widened = audienceWidened(record.readers, readers);
  const current = sharingDestination(rules, paths, channelId);
  const destination =
    widened || record.revision !== rules.revision || current === "private" || configurationLimit === "private"
      ? "private"
      : current === "ask" || configurationLimit === "ask"
        ? "ask"
        : "channel";
  return { owner, name, readers, destination, revision: rules.revision, widened };
}
async function sharingTriggerId(tx: Executor, run: Run) {
  const [r] = await tx
    .select({ id: runs.triggerMessageId })
    .from(runs)
    .where(and(eq(runs.orgId, run.orgId), eq(runs.id, run.id)));
  return r?.id;
}
async function sendSharedText(
  tx: Executor,
  run: Run,
  threadId: string | null,
  content: string,
  readers: string[],
  channelId = run.channelId,
) {
  return insertMessage(tx, {
    orgId: run.orgId,
    channelId,
    threadId,
    author: { type: "agent", agentId: run.agentId, runId: null, hop: run.hop, stretchId: null },
    body: content,
    meta: { producerRunIds: [run.id] },
    audience: readers,
    exactText: true,
  });
}
async function sendPrivateText(tx: Executor, run: Run, owner: string, content: string) {
  const place = await heldAnswerPlace(tx, run.orgId, run.agentId, [owner]);
  if (
    !place ||
    place.owner !== owner ||
    (await personalPostRefusal(tx, { orgId: run.orgId, agentId: run.agentId, channelId: place.channelId }))
  )
    throw new ForbiddenError();
  return sendSharedText(tx, run, null, content, [owner], place.channelId);
}
async function sendSharingNotice(
  tx: Executor,
  run: Run,
  threadId: string | null,
  owner: string,
  readers: string[],
  pending: boolean,
) {
  const load = loadStrings[await personLocale(tx, owner)] ?? loadStrings.en;
  if (!load) throw new ForbiddenError();
  const strings = (await load()).dataSharing as Record<string, string>;
  return insertMessage(tx, {
    orgId: run.orgId,
    channelId: run.channelId,
    threadId,
    author: { type: "agent", agentId: run.agentId, runId: null, hop: run.hop, stretchId: null },
    body: (pending ? strings.askPending : strings.privateSent) ?? "Private reply",
    audience: readers,
    exactText: true,
  });
}
async function auditSharing(tx: Executor, r: Request, status: string, person = false) {
  await recordAudit(tx, {
    orgId: r.orgId,
    actor: person ? { type: "person", id: r.ownerId } : { type: "agent", id: r.agentId },
    action: `agent.sharing_${status}`,
    target: { type: "sharing_decision", id: r.id },
    details: { revision: r.revision },
    runId: r.runId,
  });
}
// Only the sanitized text crosses this boundary. Traces, attachments, receipts, cards
// and every other product of the underlying execution keep their original restrictions.
export async function deliverSharing(
  tx: Executor,
  run: Run,
  threadId: string | null,
  body: string,
  sideEffects?: PostedMessage[],
) {
  const state = await checkSharingDelivery(tx, run, threadId);
  if (!state) return null;
  const { owner, readers, revision, destination } = state;
  const content = scrubSignIns(redactCredentials(body.trim()), "••••").text;
  if (!content) throw new ForbiddenError();
  const [prior] = await tx
    .select({ id: decisions.messageId })
    .from(decisions)
    .where(
      and(
        eq(decisions.orgId, run.orgId),
        eq(decisions.runId, run.id),
        eq(decisions.digest, digest(content)),
        sql`${decisions.threadId} is not distinct from ${threadId}::uuid`,
      ),
    )
    .limit(1);
  if (prior) {
    const [message] = prior.id
      ? await tx
          .select()
          .from(schema.messages)
          .where(
            and(
              eq(schema.messages.orgId, run.orgId),
              eq(schema.messages.channelId, run.channelId),
              eq(schema.messages.id, prior.id),
            ),
          )
      : [];
    if (!message) throw new ForbiddenError();
    return message;
  }
  const pending = destination === "ask";
  const [row] = await tx
    .insert(decisions)
    .values({
      orgId: run.orgId,
      agentId: run.agentId,
      ownerId: owner,
      runId: run.id,
      channelId: run.channelId,
      threadId,
      readers,
      revision,
      content: pending ? content : null,
      digest: digest(content),
      status: pending ? "pending" : destination === "channel" ? "shared" : "dm",
      expiresAt: new Date(Date.now() + 15 * 60_000),
      decidedAt: pending ? null : new Date(),
    })
    .returning();
  if (!row) throw new ForbiddenError();
  const message = pending
    ? null
    : destination === "channel"
      ? await sendSharedText(tx, run, threadId, content, readers)
      : await sendPrivateText(tx, run, owner, content);
  const posted =
    destination === "channel" ? message : await sendSharingNotice(tx, run, threadId, owner, readers, pending);
  if (!posted) throw new ForbiddenError();
  if (message && destination === "private") sideEffects?.push(message);
  await tx
    .update(decisions)
    .set({ messageId: posted.id })
    .where(and(eq(decisions.orgId, row.orgId), eq(decisions.id, row.id)));
  await auditSharing(tx, row, row.status);
  return posted;
}
async function sharingRun(tx: Executor, r: Request) {
  const [run] = await tx
    .select({
      id: runs.id,
      orgId: runs.orgId,
      agentId: runs.agentId,
      channelId: runs.channelId,
      hop: runs.hop,
      threadRootId: runs.threadRootId,
    })
    .from(runs)
    .where(
      and(eq(runs.orgId, r.orgId), eq(runs.agentId, r.agentId), eq(runs.channelId, r.channelId), eq(runs.id, r.runId)),
    );
  if (!run) throw new NotFoundError();
  return run;
}
export async function refreshSharingDestinations(pubsub: PubSub | undefined, messages: PostedMessage[]) {
  for (const message of messages)
    for (const part of [...(message.before ?? []), message]) {
      await publishChannelEvent(pubsub, {
        type: "message.created",
        channelId: part.channelId,
        messageId: part.id,
        threadId: part.threadId,
        agentRunId: null,
        authorUserId: null,
      }).catch(() => {});
    }
}
export async function pendingSharing(db: Database, orgId: string, actor: string) {
  await requireActiveMembership(db, actor, orgId);
  await db
    .update(decisions)
    .set({ status: "cancelled", content: null, decidedAt: new Date() })
    .where(
      and(
        eq(decisions.orgId, orgId),
        eq(decisions.ownerId, actor),
        eq(decisions.status, "pending"),
        sql`${decisions.expiresAt} <= now()`,
      ),
    );
  const [pending] = await db.select({ id: decisions.id }).from(decisions).where(activePreviews(orgId, actor)).limit(1);
  if (!pending) return [];
  return db.transaction(async (tx) => {
    await lockAudience(tx, orgId);
    const rows = await tx.select().from(decisions).where(activePreviews(orgId, actor)).orderBy(decisions.createdAt);
    const items = [];
    for (const r of rows) {
      if (!r.content || digest(r.content) !== r.digest) continue;
      const state = await checkSharingDelivery(tx, await sharingRun(tx, r), r.threadId).catch((e) => {
        if (e instanceof ForbiddenError || e instanceof NotFoundError) return null;
        throw e;
      });
      if (!state || state.owner !== actor) continue;
      const names = rowsOf<{ name: string }>(
        await tx.execute(
          sql`select u.name||' (@'||coalesce(om.handle,u.name)||')' as name from organization_members om join users u on u.id=om.user_id where om.org_id=${orgId}::uuid and u.id in (select jsonb_array_elements_text(${JSON.stringify(r.readers)}::jsonb)) order by u.id`,
        ),
      );
      items.push({
        id: r.id,
        agentId: r.agentId,
        channelId: r.channelId,
        channelName: state.name,
        threadId: r.threadId,
        audience: names.map((n) => n.name),
        content: r.content,
        expiresAt: r.expiresAt.toISOString(),
      });
    }
    return items;
  });
}
export async function decideSharing(
  db: Database,
  orgId: string,
  actor: string,
  id: string,
  action: "share" | "dm" | "cancel",
  pubsub?: PubSub,
) {
  await requireActiveMembership(db, actor, orgId);
  const sideEffects: PostedMessage[] = [];
  const result = await db.transaction(async (tx) => {
    await lockAudience(tx, orgId);
    const [r] = await tx
      .select()
      .from(decisions)
      .where(and(eq(decisions.orgId, orgId), eq(decisions.ownerId, actor), eq(decisions.id, id)))
      .for("update");
    if (!r) throw new NotFoundError();
    if (r.status !== "pending") return { status: r.status };
    const finishSharing = async (status: string, messageId: string | null = null) => {
      await tx
        .update(decisions)
        .set({ status, messageId, content: null, decidedAt: new Date() })
        .where(and(eq(decisions.orgId, orgId), eq(decisions.id, id)));
      await auditSharing(tx, r, status, true);
      return { status };
    };
    if (action === "cancel" || r.expiresAt <= new Date()) return finishSharing("cancelled");
    if (!r.content || digest(r.content) !== r.digest) return finishSharing("changed");
    const run = await sharingRun(tx, r);
    const state = await checkSharingDelivery(tx, run, r.threadId);
    if (!state || state.owner !== actor) throw new ForbiddenError();
    if (
      action === "share" &&
      state.destination !== "private" &&
      (!sameReaders(r.readers, state.readers) || r.revision !== state.revision)
    ) {
      await finishSharing("changed");
      await tx
        .insert(decisions)
        .values({ ...r, id: crypto.randomUUID(), readers: state.readers, revision: state.revision });
      return { status: "changed" };
    }
    if (action === "share" && state.destination !== "private") {
      const posted = await sendSharedText(tx, run, r.threadId, r.content, state.readers);
      sideEffects.push(posted);
      return finishSharing("shared", posted.id);
    }
    const message = await sendPrivateText(tx, run, actor, r.content);
    sideEffects.push(message, await sendSharingNotice(tx, run, r.threadId, actor, state.readers, false));
    return finishSharing("dm", message.id);
  });
  await refreshSharingDestinations(pubsub, sideEffects);
  return result;
}
