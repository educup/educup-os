import { and, type Executor, inArray, rowsOf, type SQL, schema, sql } from "@agenteschat/db";
import { audienceSql } from "../audience";
import { confidentialThreadSql } from "../confidential";
import { ForbiddenError } from "../errors";
import { channelMaySql } from "../permissions";
import { visibleMessageSql } from "../personal-agents/activity";
import { filesAdmissible, heldMessageSql } from "../personal-agents/admit";
import { anchorReadersSql, personalReachSql } from "../personal-agents/reach";
import { peerCopyReadableSql } from "./consultation-source";
import { attachedFileSql } from "./context-files";

const { messages, channelMembers } = schema;

/** Standing access only. A one-message invitation must never grant timeline or channel access. */
export const externalReadsSql = (agentId: SQL, channelId: SQL): SQL<boolean> =>
  sql<boolean>`exists (select 1 from ${channelMembers} xr
    where xr.channel_id = ${channelId} and xr.agent_id = ${agentId})`;

/**
 * Whether the conversation a question or a note to an external agent came from (ADR 0283 §13) still lets it read:
 * resolved now, in the same statement as the content, never from what was stored when it was asked. The source is a
 * conversation (`channelId`) and, when there is one, the message the asking chain started from (`messageId`): it must
 * still be there, in that conversation, not deleted and outside a confidential thread by its current root (a message
 * moved into a confidential thread since is out). False with no conversation.
 */
export const originReadableSql = (agentId: SQL, origin: { orgId: SQL; channelId: SQL; messageId: SQL }): SQL<boolean> =>
  sql<boolean>`(${origin.channelId} is not null
    and exists (select 1 from ${schema.channels} oc where oc.id = ${origin.channelId} and oc.org_id = ${origin.orgId}
      and oc.archived_at is null)
    and ${externalReadsSql(agentId, origin.channelId)}
    and (${origin.messageId} is null or exists (select 1 from ${schema.messages} om
      where om.org_id = ${origin.orgId} and om.id = ${origin.messageId} and om.channel_id = ${origin.channelId}
        and om.deleted_at is null and coalesce(om.meta ->> 'confidential', '') <> 'true'
        and not ${confidentialThreadSql(origin.orgId, sql`coalesce(om.thread_id, om.id)`)})))`;

/**
 * A message the agent reads only while every conversation it may carry words from allows it (ADR 0283 §13): each copy
 * another agent made for it (`meta.consultation`, a question, a note or a mention's note) carries all its sources
 * (`meta.consultation.origins`), and an answer delivered as a notice carries its answering run's (`meta.noticeOrigins`); it
 * is readable only while `originReadableSql` holds for every one. One marked as a consultation without sources is
 * never read (fail closed). Any other message: true.
 */
export const consultationMessageReadableSql = (
  agentId: SQL,
  message: { id: SQL; orgId: SQL; meta: SQL },
): SQL<boolean> => {
  const allReadable = (origins: SQL) => sql`not exists (select 1 from jsonb_array_elements(${origins}) xo
      where not ${originReadableSql(agentId, {
        orgId: message.orgId,
        channelId: sql`nullif(xo ->> 'channelId', '')::uuid`,
        messageId: sql`nullif(xo ->> 'messageId', '')::uuid`,
      })})`;
  return sql<boolean>`((not (${message.meta} ? 'consultation') or (
      jsonb_typeof(${message.meta} -> 'consultation' -> 'origins') = 'array'
      and jsonb_array_length(${message.meta} -> 'consultation' -> 'origins') > 0
      and case when ${message.meta}->'consultation' ? 'grant'
        then ${peerCopyReadableSql(agentId, message.orgId, message.id, message.meta)}
        else ${allReadable(sql`${message.meta} -> 'consultation' -> 'origins'`)} end))
    and (not (${message.meta} ? 'noticeOrigins') or (jsonb_typeof(${message.meta} -> 'noticeOrigins') = 'array'
      and ${allReadable(sql`${message.meta} -> 'noticeOrigins'`)})))`;
};

/**
 * What it may not read: a deleted message, a notice for an agent, a confidential thread's words. A thread is
 * confidential by its row (`confidential_threads`, on the root the message is under now), the one record that says so
 * at once: a message's own `meta.confidential` comes with its seal, which a message written while the mark committed
 * or moved into the thread since gets only at the daily pass (`sealStragglers`). The flag is checked too.
 */
const readableAlways = (
  requester: string | null,
) => sql`${messages.deletedAt} is null and ${messages.meta} -> 'notice' is null
  and ${visibleMessageSql(requester)}
  and coalesce(${messages.meta} ->> 'confidential', '') <> 'true'
  and not ${confidentialThreadSql(sql`${messages.orgId}`, sql`coalesce(${messages.threadId}, ${messages.id})`)}`;

/**
 * What it may read, for this agent: `readableAlways`, and a question or a note another agent sent it only while the
 * conversation it came from still allows it (ADR 0283 §13, `consultationMessageReadableSql`).
 */
export const externalReadable = (agentId: string, requester: string | null = null) =>
  and(
    readableAlways(requester),
    requester === null
      ? undefined
      : sql`${messages.authorAgentId} = ${agentId}::uuid and ${messages.meta}->'approval'->>'requester_id' = ${requester}`,
    consultationMessageReadableSql(sql`${agentId}::uuid`, {
      id: sql`${messages.id}`,
      orgId: sql`${messages.orgId}`,
      meta: sql`${messages.meta}`,
    }),
  ) as SQL;

/** A retained, explicit mention by the current owner grants only this original message.
 * Re-evaluate on delivery, read and reply. Neither a reply in the same thread nor a moved message qualifies.
 * The called channel follows the same reach rule as a native personal run, without expanding to its history.
 */
export const personalInvocationSql = (agentId: SQL) => sql<boolean>`exists (
  select 1 from ${schema.externalAgentWakes} iw
  join ${schema.agents} ia on ia.id = iw.agent_id and ia.org_id = iw.org_id
  join ${schema.channels} ic on ic.id = iw.channel_id and ic.org_id = iw.org_id
  join ${channelMembers} im on im.channel_id = ic.id and im.org_id = ic.org_id and im.user_id = ia.owner_user_id
  where iw.org_id = ${messages.orgId} and iw.agent_id = ${agentId}
    and iw.cancelled_at is null
    and iw.message_id = ${messages.id} and iw.channel_id = ${messages.channelId}
    and iw.thread_root_id is not distinct from ${messages.threadId}
    and ic.archived_at is null
    -- A DM wake is classified by conversation even when its owner's explicit mention invited the agent.
    and ((iw.reason = 'mention' and ic.kind = 'channel')
      or (iw.reason = 'dm' and ic.kind = 'dm' and ic.dm_key like 'u:%|u:%'))
    and ia.external and ia.deleted_at is null and ia.admin_hold_at is null and ia.operator_hold_at is null
    and ${messages.authorType} = 'person' and ${messages.authorUserId} = ia.owner_user_id
    and ia.id = any(${messages.mentionedAgentIds}) and ${messages.editedAt} is null
    and ${messages.audience} is null and ${readableAlways(null)}
    and ${personalReachSql("ia", "ic", sql`array[ic.id]`)}
    and ${channelMaySql(sql`ic.org_id`, sql`ic.id`, sql`ia.owner_user_id`, "talk_to_agents")}
    and ${channelMaySql(sql`ic.org_id`, sql`ic.id`, sql`ia.owner_user_id`, "post")}
)`;

/** One wake selects one authority. Never combine invitations from other messages in the thread. */
const invocationMode = sql`case
  when ca.scope = 'workspace' then 'workspace'
  when ci.dm_key = 'a:' || ca.id::text || '|u:' || ca.owner_user_id then 'own_dm'
  when (ca.reach->'contextVersion') is distinct from '1'::jsonb and
    ca.reach->(case when ci.kind='dm' then 'dms' else 'channels' end)->>'mode' in ('all','some') then 'mentioned'
  when ci.kind = 'dm' then coalesce(ca.reach->'dms'->>'mode','mentioned')
  else coalesce(ca.reach->'channels'->>'mode','mentioned') end`;

const invocationFrom = (agentId: string, wakeId: string) => sql`
  from ${schema.externalAgentWakes} cw
  join ${schema.agents} ca on ca.id = cw.agent_id and ca.org_id = cw.org_id
  join ${schema.channels} ci on ci.id = cw.channel_id and ci.org_id = cw.org_id
  join ${messages} cm on cm.org_id = cw.org_id and cm.id = cw.message_id and cm.channel_id = ci.id
  where cw.id = ${wakeId}::uuid and cw.agent_id = ${agentId}::uuid and cw.cancelled_at is null
    and ca.external and ca.deleted_at is null and ca.archived_at is null and ca.admin_hold_at is null and ca.operator_hold_at is null
    and ci.deleted_at is null and ci.archived_at is null
    and cm.thread_id is not distinct from cw.thread_root_id and cm.deleted_at is null
    and cm.audience is null and cm.author_type = 'person' and cm.meta->'notice' is null
    and coalesce(cm.meta->>'confidential','') <> 'true'
    and not ${confidentialThreadSql(sql`cw.org_id`, sql`coalesce(cm.thread_id,cm.id)`)}
    and exists (select 1 from ${channelMembers} member where member.channel_id = ci.id and member.user_id = cm.author_user_id)
    and ${channelMaySql(sql`ci.org_id`, sql`ci.id`, sql`cm.author_user_id`, "talk_to_agents")}
    and ${channelMaySql(sql`ci.org_id`, sql`ci.id`, sql`cm.author_user_id`, "post")}
    and ((ca.scope = 'workspace' and ${externalReadsSql(sql`ca.id`, sql`ci.id`)}
        and ${audienceSql("ca", sql`cm.author_user_id`, { channelId: sql`ci.id` })}
        and (cw.reason <> 'mention' or ca.id = any(cm.mentioned_agent_ids)))
      or (ca.scope = 'personal' and cm.author_user_id = ca.owner_user_id
        and ${personalReachSql("ca", "ci", sql`array[ci.id]`)}
        and ((cw.reason = 'dm' and ci.dm_key = 'a:' || ca.id::text || '|u:' || ca.owner_user_id and ${externalReadsSql(sql`ca.id`, sql`ci.id`)})
          or (cm.edited_at is null and ca.id = any(cm.mentioned_agent_ids)
            and ((cw.reason = 'mention' and ci.kind = 'channel')
              or (cw.reason = 'dm' and ci.kind = 'dm' and ci.dm_key like 'u:%|u:%'))))))`;

export async function externalAccessMode(db: Executor, agentId: string, wakeId: string): Promise<string | null> {
  return (
    rowsOf<{ mode: string }>(
      await db.execute(sql`select ${invocationMode} as mode ${invocationFrom(agentId, wakeId)}`),
    )[0]?.mode ?? null
  );
}

/** The target must also pass externalReadable. Cross-channel reads must be safe for all possible reply readers. */
export function externalContextSql(agentId: string, wakeId: string): SQL<boolean> {
  return sql<boolean>`(not ${heldMessageSql(sql`${messages}`)} and exists (select 1 ${invocationFrom(agentId, wakeId)}
    and cw.org_id = ${messages.orgId}
    and ((ca.scope = 'workspace' and ${externalReadsSql(sql`ca.id`, sql`${messages.channelId}`)}
      and exists(select 1 from ${schema.channels} tc where tc.id = ${messages.channelId} and tc.org_id = cw.org_id
        and tc.archived_at is null and tc.deleted_at is null))
      or (ca.scope = 'personal' and (
        (ci.id = ${messages.channelId} and (
          ${messages.id} = cw.message_id
          or ${invocationMode} in ('own_dm','current_channel','all','some')
          or (${invocationMode} = 'current_thread' and coalesce(${messages.threadId},${messages.id}) = coalesce(cm.thread_id,cm.id))))
        or (ci.id <> ${messages.channelId} and ca.reach->'contextVersion' = '1'::jsonb
          and ${invocationMode} in ('own_dm','current_channel','some','all') and exists (
          select 1 from ${schema.channels} tc where tc.id = ${messages.channelId} and tc.kind in ('channel','dm')
            and (tc.kind = 'channel' or tc.dm_key like 'u:%|u:%')
            and ${personalReachSql("ca", "tc", sql`array[]::uuid[]`)}
            and ((tc.kind = 'channel' and tc.visibility = 'public') or not exists (
              select 1 from ${anchorReadersSql(sql`cw.org_id`, sql`ci.id`)} cr
              where not exists(select 1 from ${channelMembers} tr where tr.channel_id = tc.id and tr.user_id = cr.user_id)
            ))
        ))
      ))
    )))`;
}

type Sources = NonNullable<typeof schema.externalAgentWakes.$inferSelect.contextSources>;
type FileSource = Sources["files"][number];

async function verifySources(
  db: Executor,
  agentId: string,
  wakeId: string,
  ids: string[],
  files: readonly FileSource[],
) {
  if (!ids.length) throw new ForbiddenError();
  const rows = await db
    .select({
      id: messages.id,
      channelId: messages.channelId,
      threadId: messages.threadId,
      editedAt: messages.editedAt,
      orgId: messages.orgId,
    })
    .from(messages)
    .where(and(inArray(messages.id, ids), externalReadable(agentId), externalContextSql(agentId, wakeId)));
  const first = rows[0];
  if (!first || rows.length !== ids.length) throw new ForbiddenError();
  if (files.length) {
    const a = schema.artifacts;
    const fileIds = [...new Set(files.map((file) => file.id))];
    const visible = await db
      .select({ id: a.id, version: a.currentVersion, messageId: messages.id })
      .from(messages)
      .innerJoin(a, attachedFileSql(agentId))
      .where(and(inArray(a.id, fileIds), inArray(messages.id, ids), sql`${messages.orgId} = ${first.orgId}`));
    const admitted = await filesAdmissible(db, first.orgId, null, fileIds);
    if (
      files.some(
        (f) =>
          !admitted.has(f.id) ||
          !visible.some((v) => v.id === f.id && v.version === f.version && v.messageId === f.messageId),
      )
    )
      throw new ForbiddenError();
  }
  return rows.map(({ id, channelId, threadId, editedAt }) => ({
    id,
    channelId,
    threadId,
    editedAt: editedAt?.toISOString() ?? null,
  }));
}

/** Serialize parallel pages with delivery, retaining references only. Never persist a blob key or text. */
export async function rememberExternalContext(
  db: Executor,
  agentId: string,
  wakeId: string,
  messageIds: readonly string[],
  files: readonly FileSource[] = [],
  t3Access?: Sources["t3Access"],
) {
  const ids = [...new Set(messageIds)];
  if (!ids.length && !files.length) return;
  const w = schema.externalAgentWakes;
  await db.transaction(async (tx) => {
    const [wake] = await tx
      .select({ sources: w.contextSources })
      .from(w)
      .where(sql`${w.id}=${wakeId} and ${w.agentId}=${agentId}`)
      .for("update");
    if (!wake) throw new ForbiddenError();
    const seen = await verifySources(tx, agentId, wakeId, ids, files);
    const prior: Sources = wake.sources ?? { messages: [], files: [] };
    const oldAccess = prior.t3Access;
    if (
      oldAccess &&
      (oldAccess.link !== t3Access?.link ||
        oldAccess.principal !== t3Access?.principal ||
        (oldAccess.tokenId !== t3Access?.tokenId && !oldAccess.link))
    )
      throw new ForbiddenError();
    const byId = new Map(prior.messages.map((m) => [m.id, m]));
    for (const row of seen) {
      const old = byId.get(row.id);
      if (old && !sameVersion(old, row)) throw new ForbiddenError();
      byId.set(row.id, row);
    }
    const byFile = new Map(prior.files.map((f) => [`${f.messageId}:${f.id}:${f.version}`, f]));
    for (const { messageId, id, version } of files)
      byFile.set(`${messageId}:${id}:${version}`, { messageId, id, version });
    await tx
      .update(w)
      .set({
        contextSources: {
          t3Generation: prior.t3Generation,
          t3Access,
          messages: [...byId.values()],
          files: [...byFile.values()],
        },
      })
      .where(sql`${w.id}=${wakeId}`);
  });
}

function sameVersion(a: Sources["messages"][number], b: Sources["messages"][number]) {
  return a.channelId === b.channelId && a.threadId === b.threadId && a.editedAt === b.editedAt;
}

export async function recheckExternalContext(db: Executor, agentId: string, wakeId: string, sources: Sources) {
  const current = await verifySources(
    db,
    agentId,
    wakeId,
    sources.messages.map((m) => m.id),
    sources.files,
  );
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const source of sources.messages) {
    const found = byId.get(source.id);
    if (!found || !sameVersion(source, found)) throw new ForbiddenError();
  }
}
