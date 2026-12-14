import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, inArray, schema, sql } from "@agenteschat/db";
import { NotFoundError } from "../errors";
import { publishChannelEvent } from "../events";
import { enqueue } from "../outbox";
import type { ExternalAgentPrincipal } from "./principal";

const { agents, channels, externalAgentWakes, messages } = schema;

/**
 * How long an external agent's "is answering" shows after `set_working` (ADR 0281 §6), or after an
 * interim post: calling it again, or posting another interim message, starts the time over.
 */
export const EXTERNAL_WORKING_MS = 120_000;
/** Clears one wake's working state once its time is up, unless the agent refreshed it meanwhile. */
export const EXTERNAL_WORKING_JOB = "external_agent.working";
/** How many of a place's waiting wakes one post settles: a DM left unanswered for weeks has no more to say. */
const SETTLE_MAX = 50;

/** `meta.external.interim` of a post: a message on the way, never the answer. */
export const interimPostSql = (meta: unknown) => sql`coalesce(${meta} -> 'external' ->> 'interim', '') = 'true'`;

/**
 * Where the agent's answer to a wake's message goes (ADR 0281 §4): the message's thread, under it in a channel, or the
 * DM's own timeline (null). `wake` is the `external_agent_wakes` row, `kind` its conversation's kind.
 */
export const wakePlaceSql = (wake: { messageId: unknown; threadRootId: unknown }, kind: unknown) =>
  sql`case when ${kind} = 'dm' then ${wake.threadRootId} else coalesce(${wake.threadRootId}, ${wake.messageId}) end`;

/**
 * Whether the agent answered a wake's message: a post of its own, not an interim one, in the place its answer goes, after
 * the message (ADR 0281 §6). `wakeMessage` is the waking message (its `created_at`), `kind` the conversation's kind.
 */
export const wakeAnsweredSql = (
  wake: { orgId: unknown; agentId: unknown; channelId: unknown; messageId: unknown; threadRootId: unknown },
  wakeMessageCreatedAt: unknown,
  kind: unknown,
) => sql<boolean>`exists (select 1 from ${messages} xa
    where xa.org_id = ${wake.orgId} and xa.channel_id = ${wake.channelId}
      and xa.author_type = 'agent' and xa.author_agent_id = ${wake.agentId}
      and xa.thread_id is not distinct from (${wakePlaceSql(wake, kind)})
      and xa.created_at > ${wakeMessageCreatedAt} and xa.deleted_at is null
      and not ${interimPostSql(sql`xa.meta`)})`;

interface WakePlace {
  id: string;
  messageId: string;
  channelId: string;
  /** Where its answer goes (`wakePlaceSql`): the thread the working row and the events name. */
  place: string | null;
}

/** Its events go where its answer goes; the receipt is on the message itself. */
async function announceWorking(pubsub: PubSub | undefined, agentId: string, rows: WakePlace[]) {
  for (const w of rows) {
    const where = { channelId: w.channelId, agentId, runId: w.id };
    await publishChannelEvent(pubsub, { type: "message.claimed", ...where, messageId: w.messageId });
    await publishChannelEvent(pubsub, { type: "agent.thinking", ...where, threadId: w.place, external: true });
  }
}

/** Its row goes; the receipt reads "seen" again, or "answered" when `answered` (its answer is the message after it). */
async function announceStopped(pubsub: PubSub | undefined, agentId: string, rows: WakePlace[], answered: boolean) {
  for (const w of rows) {
    const where = { channelId: w.channelId, agentId, runId: w.id };
    await publishChannelEvent(pubsub, { type: "agent.idle", ...where, threadId: w.place });
    if (!answered)
      await publishChannelEvent(pubsub, {
        type: "agent.run.released",
        ...where,
        threadId: w.place,
        messageId: w.messageId,
      });
  }
}

const placeColumns = {
  id: externalAgentWakes.id,
  messageId: externalAgentWakes.messageId,
  channelId: externalAgentWakes.channelId,
  place: sql<
    string | null
  >`(${wakePlaceSql({ messageId: externalAgentWakes.messageId, threadRootId: externalAgentWakes.threadRootId }, channels.kind)})`,
};

/** These wakes of the agent, with where their answer goes. */
async function wakesById(db: Executor, p: Pick<ExternalAgentPrincipal, "orgId" | "agentId">, ids: string[]) {
  if (ids.length === 0) return [] as WakePlace[];
  return db
    .select(placeColumns)
    .from(externalAgentWakes)
    .innerJoin(channels, eq(channels.id, externalAgentWakes.channelId))
    .where(
      and(
        eq(externalAgentWakes.orgId, p.orgId),
        eq(externalAgentWakes.agentId, p.agentId),
        inArray(externalAgentWakes.id, ids),
      ),
    );
}

/**
 * Marks these wakes "answering" until `EXTERNAL_WORKING_MS` from now, keeping when it began if it was still on, and
 * queues the check that clears it once that time is up. Returns until when.
 */
async function markWorking(
  deps: { db: Database; pubsub?: PubSub },
  p: Pick<ExternalAgentPrincipal, "orgId" | "agentId">,
  wakes: WakePlace[],
): Promise<Date> {
  const now = new Date();
  const until = new Date(now.getTime() + EXTERNAL_WORKING_MS);
  if (wakes.length === 0) return until;
  const ids = wakes.map((w) => w.id);
  await deps.db.transaction(async (tx) => {
    await tx
      .update(externalAgentWakes)
      .set({
        workingSince: sql`case when ${externalAgentWakes.workingUntil} > ${now.toISOString()}::timestamptz
          then ${externalAgentWakes.workingSince} else ${now.toISOString()}::timestamptz end`,
        workingUntil: until,
      })
      .where(and(eq(externalAgentWakes.agentId, p.agentId), inArray(externalAgentWakes.id, ids)));
    for (const id of ids)
      await enqueue(tx, {
        orgId: p.orgId,
        kind: EXTERNAL_WORKING_JOB,
        payload: { wakeId: id, until: until.toISOString() },
        dedupeKey: `${EXTERNAL_WORKING_JOB}:${id}:${until.getTime()}`,
        runAt: until,
      });
  });
  await announceWorking(deps.pubsub, p.agentId, wakes);
  return until;
}

/** Clears these wakes' "answering"; returns the ones that were on. */
async function clearWorking(db: Executor, agentId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const cleared = await db
    .update(externalAgentWakes)
    .set({ workingSince: null, workingUntil: null })
    .where(
      and(
        eq(externalAgentWakes.agentId, agentId),
        inArray(externalAgentWakes.id, ids),
        sql`${externalAgentWakes.workingUntil} is not null`,
      ),
    )
    .returning({ id: externalAgentWakes.id });
  return new Set(cleared.map((r) => r.id));
}

/**
 * `set_working` (ADR 0281 §6): the agent says it is answering a message that woke it (`working: true`), or that it
 * stopped without answering (`false`). The message is one it may answer, by `reply_to_message`'s own check
 * (`target`), and one that woke it. Idempotent: true again refreshes the time, false again changes nothing.
 */
export async function setExternalWorking(
  deps: { db: Database; pubsub?: PubSub },
  p: Pick<ExternalAgentPrincipal, "orgId" | "agentId">,
  target: { id: string },
  working: boolean,
) {
  const [wake] = await deps.db
    .select({ id: externalAgentWakes.id })
    .from(externalAgentWakes)
    .where(
      and(
        eq(externalAgentWakes.orgId, p.orgId),
        eq(externalAgentWakes.agentId, p.agentId),
        eq(externalAgentWakes.messageId, target.id),
      ),
    );
  if (!wake) throw new NotFoundError("This message did not wake this agent", "external_agent.wake");
  const rows = await wakesById(deps.db, p, [wake.id]);
  if (working) {
    const until = await markWorking(deps, p, rows);
    return { message_id: target.id, working: true, until: until.toISOString() };
  }
  const cleared = await clearWorking(deps.db, p.agentId, [wake.id]);
  await announceStopped(
    deps.pubsub,
    p.agentId,
    rows.filter((w) => cleared.has(w.id)),
    false,
  );
  return { message_id: target.id, working: false, until: null };
}

/**
 * After the agent posts (ADR 0281 §6): the wakes it answers there are the ones waiting in that place
 * (their message came after its last answer there), and the one `reply_to_message` named. A final post answers them:
 * their "answering" ends and their receipt reads answered. An interim post (`interim`) answers nothing: it marks them
 * "answering", as `set_working` would, or gives them their time again.
 */
export async function afterExternalPost(
  deps: { db: Database; pubsub?: PubSub },
  p: Pick<ExternalAgentPrincipal, "orgId" | "agentId">,
  post: { id: string; channelId: string; threadId: string | null; replyTo: string | null; interim: boolean },
) {
  const [posted] = await deps.db
    .select({ createdAt: messages.createdAt })
    .from(messages)
    .where(and(eq(messages.orgId, p.orgId), eq(messages.id, post.id)));
  if (!posted) return;
  const place = post.threadId;
  // The wakes waiting where it posted: their message after its last answer there (this post aside) and not after this
  // post; and one that is still "answering" there, whenever its message came.
  const waiting = await deps.db
    .select(placeColumns)
    .from(externalAgentWakes)
    .innerJoin(channels, eq(channels.id, externalAgentWakes.channelId))
    .innerJoin(
      messages,
      and(eq(messages.orgId, externalAgentWakes.orgId), eq(messages.id, externalAgentWakes.messageId)),
    )
    .where(
      and(
        eq(externalAgentWakes.orgId, p.orgId),
        eq(externalAgentWakes.agentId, p.agentId),
        eq(externalAgentWakes.channelId, post.channelId),
        sql`(${wakePlaceSql({ messageId: externalAgentWakes.messageId, threadRootId: externalAgentWakes.threadRootId }, channels.kind)}) is not distinct from ${place}::uuid`,
        sql`(${externalAgentWakes.workingUntil} is not null or (${messages.createdAt} <= ${posted.createdAt}
          and ${messages.createdAt} > coalesce((select max(xl.created_at) from ${messages} xl
            where xl.org_id = ${p.orgId}::uuid and xl.channel_id = ${post.channelId}::uuid
              and xl.author_type = 'agent' and xl.author_agent_id = ${p.agentId}::uuid
              and xl.thread_id is not distinct from ${place}::uuid and xl.id <> ${post.id}::uuid
              and xl.deleted_at is null and not ${interimPostSql(sql`xl.meta`)}), '-infinity'::timestamptz)))`,
      ),
    )
    .orderBy(sql`${externalAgentWakes.seq} desc`)
    .limit(SETTLE_MAX);
  const named = post.replyTo
    ? await deps.db
        .select(placeColumns)
        .from(externalAgentWakes)
        .innerJoin(channels, eq(channels.id, externalAgentWakes.channelId))
        .where(
          and(
            eq(externalAgentWakes.orgId, p.orgId),
            eq(externalAgentWakes.agentId, p.agentId),
            eq(externalAgentWakes.messageId, post.replyTo),
          ),
        )
    : [];
  const wakes = [...new Map([...waiting, ...named].map((w) => [w.id, w])).values()];
  if (wakes.length === 0) return;
  if (post.interim) {
    await markWorking(deps, p, wakes);
    return;
  }
  const cleared = await clearWorking(
    deps.db,
    p.agentId,
    wakes.map((w) => w.id),
  );
  await announceStopped(
    deps.pubsub,
    p.agentId,
    wakes.filter((w) => cleared.has(w.id)),
    true,
  );
  for (const w of wakes)
    await publishChannelEvent(deps.pubsub, {
      type: "message.handled",
      channelId: w.channelId,
      messageId: w.messageId,
      agentId: p.agentId,
      runId: w.id,
      status: "done",
    });
}

/**
 * The time of one `set_working` is up (`EXTERNAL_WORKING_JOB`): its "answering" ends, unless the agent refreshed it
 * since (its time is later than this job's), answered (already cleared) or stopped.
 */
export async function expireExternalWorking(deps: { db: Database; pubsub?: PubSub }, wakeId: string, until: string) {
  const at = new Date(until);
  if (Number.isNaN(at.getTime())) return;
  const [row] = await deps.db
    .update(externalAgentWakes)
    .set({ workingSince: null, workingUntil: null })
    .where(
      and(
        eq(externalAgentWakes.id, wakeId),
        sql`${externalAgentWakes.workingUntil} <= ${at.toISOString()}::timestamptz`,
      ),
    )
    .returning({ orgId: externalAgentWakes.orgId, agentId: externalAgentWakes.agentId });
  if (!row) return;
  const rows = await deps.db
    .select(placeColumns)
    .from(externalAgentWakes)
    .innerJoin(channels, eq(channels.id, externalAgentWakes.channelId))
    .where(eq(externalAgentWakes.id, wakeId));
  await announceStopped(deps.pubsub, row.agentId, rows, false);
}

/**
 * External agents "answering" in a conversation (`set_working`), as active runs for the apps' working rows: the wake's
 * id stands for the run (there is none: the run handed off at once), `external` so nobody offers to stop it. Only
 * agents the viewer may see (a personal one: its owner), as `activeRunsIn` lists runs.
 */
export async function externalWorkingIn(db: Database, orgId: string, channelId: string, viewerId: string | null) {
  const rows = await db
    .select({
      ...placeColumns,
      agentId: externalAgentWakes.agentId,
      kind: channels.kind,
      since: externalAgentWakes.workingSince,
      createdAt: externalAgentWakes.createdAt,
    })
    .from(externalAgentWakes)
    .innerJoin(channels, eq(channels.id, externalAgentWakes.channelId))
    .innerJoin(agents, and(eq(agents.id, externalAgentWakes.agentId), eq(agents.orgId, externalAgentWakes.orgId)))
    .where(
      and(
        eq(externalAgentWakes.orgId, orgId),
        eq(externalAgentWakes.channelId, channelId),
        sql`${externalAgentWakes.workingUntil} > now()`,
        sql`(${agents.scope} = 'workspace' or ${agents.ownerUserId} = ${viewerId})`,
      ),
    )
    .orderBy(externalAgentWakes.workingSince);
  const now = Date.now();
  return rows.map((r) => {
    const since = r.since ?? r.createdAt;
    return {
      runId: r.id,
      agentId: r.agentId,
      channelId,
      status: "running" as const,
      threadId: r.place,
      triggerMessageId: r.messageId,
      startedAt: since.toISOString(),
      heartbeatAt: null,
      createdAt: r.createdAt.toISOString(),
      workingMs: Math.max(0, now - since.getTime()),
      pendingMessageIds: [] as string[],
      background: false,
      // Asked in a channel's timeline it answers under the message; in a DM, in the conversation itself.
      replyInThread: r.place !== null,
      external: true as const,
    };
  });
}
