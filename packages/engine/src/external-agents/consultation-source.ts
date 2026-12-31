import { type Executor, rowsOf, type SQL, sql } from "@agenteschat/db";
import { audienceSql } from "../audience";
import { runAuthorityById } from "../authority";
import { callableAgents } from "../brakes";
import { confidentialThreadSql } from "../confidential";
import type { ConsultationOrigin } from "../consultation-origins";
import { sha256 } from "../crypto";
import { ownTypedSql } from "../message-origin";
import { channelMaySql } from "../permissions";
import { heldMessageSql } from "../personal-agents/admit";
import { anchorReadersSql, personalReachSql } from "../personal-agents/reach";
import { rightHandReaches } from "../right-hand";

type Direction = "canAsk" | "canBeAskedBy";

// The same predicate at creation, delivery and reply. Only the question crosses this boundary.
// A grant is neither membership of the source channel nor permission to read its history.
function sourceSql(direction: Direction, org: SQL, external: SQL, native: SQL, run: SQL) {
  const outbound = direction === "canAsk";
  const asker = outbound ? sql`peer_external.id` : sql`peer_native.id`;
  const permission = outbound ? sql`'canAsk'` : sql`'canBeAskedBy'`;
  const delivery = outbound
    ? sql`and peer_run.status='done' and exists (
    select 1 from external_agent_wakes pw where pw.org_id=peer_run.org_id and pw.agent_id=peer_external.id
      and pw.channel_id=peer_request.channel_id and pw.message_id=peer_request.id and pw.cancelled_at is null
      and pw.reason in ('mention','dm') and pw.thread_root_id is not distinct from peer_request.thread_id)`
    : sql``;
  const user = sql`peer_request.author_user_id`;
  const channel = sql`peer_channel.id`;
  const hasMember = (agent: SQL) => sql`exists(select 1 from channel_members pmem where pmem.channel_id=peer_channel.id
    and pmem.org_id=peer_channel.org_id and pmem.agent_id=${agent})`;
  // An owner's one-to-one DM with the asking agent can supply a question. No other DM can.
  const direct = sql`(peer_channel.kind='dm' and peer_channel.dm_key='a:' || ${asker}::text || '|u:' || peer_request.author_user_id)`;
  const explicitlyCalled = sql`(peer_external.id=any(peer_request.mentioned_agent_ids))`;
  return sql`from agent_runs peer_run
    join messages peer_request on peer_request.id=peer_run.trigger_message_id and peer_request.org_id=peer_run.org_id and peer_request.channel_id=peer_run.channel_id
    join channels peer_channel on peer_channel.id=peer_run.channel_id and peer_channel.org_id=peer_run.org_id
    join agents peer_external on peer_external.id=${external} and peer_external.org_id=peer_run.org_id
    join external_agents pe on pe.agent_id=peer_external.id and pe.org_id=peer_external.org_id
    join agents peer_native on peer_native.id=${native} and peer_native.org_id=peer_run.org_id
    left join t3_bindings pb on pb.agent_id=peer_external.id and pb.org_id=peer_run.org_id
    where peer_run.org_id=${org} and peer_run.id=${run} and peer_run.agent_id=${asker} and not peer_run.background
      and peer_external.external and not peer_native.external and peer_native.scope='workspace' and peer_external.id<>peer_native.id
      and peer_external.archived_at is null and peer_external.deleted_at is null and peer_external.admin_hold_at is null and peer_external.operator_hold_at is null
      and peer_native.archived_at is null and peer_native.deleted_at is null and peer_native.admin_hold_at is null and peer_native.operator_hold_at is null
      and pe.consultation_policy->${permission} ? peer_native.id::text
      and peer_run.thread_root_id=coalesce(peer_request.thread_id,peer_request.id) ${delivery}
      and peer_request.created_at >= (pe.consultation_policy->>'enabledAt')::timestamptz
      and peer_request.created_at >= now()-interval '24 hours'
      and ${ownTypedSql("peer_request")} and peer_request.author_user_id is not null and peer_request.edited_at is null and peer_request.deleted_at is null
      and peer_request.meta->'notice' is null and coalesce(peer_request.meta->>'confidential','')<>'true'
      and not ${heldMessageSql(sql`peer_request`)}
      and not ${confidentialThreadSql(sql`peer_request.org_id`, sql`coalesce(peer_request.thread_id,peer_request.id)`)}
      and peer_channel.archived_at is null and peer_channel.deleted_at is null
      and exists(select 1 from channel_members puser where puser.channel_id=peer_channel.id and puser.org_id=peer_channel.org_id and puser.user_id=peer_request.author_user_id)
      and ${channelMaySql(sql`peer_channel.org_id`, channel, user, "talk_to_agents")} and ${channelMaySql(sql`peer_channel.org_id`, channel, user, "post")}
      and ${audienceSql("peer_native", user, { talks: sql`true` })}
      and ${audienceSql("peer_external", user, { talks: sql`true` })}
      and (${direct} or (peer_channel.kind='channel' and ${asker}=any(peer_request.mentioned_agent_ids)
        and (${hasMember(sql`peer_native.id`)} or ${rightHandReaches(sql`peer_native`, channel)})))
      and ((peer_external.scope='personal' and peer_external.owner_user_id=peer_request.author_user_id
        and (${direct} or ${personalReachSql("peer_external", "peer_channel", sql`case when ${explicitlyCalled} then array[peer_channel.id] else array[]::uuid[] end`)}))
        or (peer_external.scope='workspace' and ${hasMember(sql`peer_external.id`)}))
      and (pb.agent_id is null or (peer_request.author_user_id=any(pb.allowed_users)
        and ((peer_external.scope='personal' and pb.owner=peer_request.author_user_id) or (peer_external.scope='workspace' and (peer_channel.id=any(pb.allowed_channels) or ${direct})))))
      `;
}

const version = sql`(pe.consultation_policy->>'revision') || '/' || coalesce(pb.generation::text,'') || '/' || coalesce(pb.oauth_revision::text,'')`;

export async function consultationGrant(
  db: Executor,
  orgId: string,
  runId: string,
  external: string,
  native: string,
  direction: Direction,
  origins: readonly ConsultationOrigin[],
) {
  const [origin] = origins;
  if (origins.length !== 1 || !origin?.messageId || !origin.channelId || origin.unknown) return null;
  const source = await runAuthorityById(db, orgId, runId);
  if (source.kind !== "person" || source.relayed || source.apart || source.answerOnly) return null;
  const [from, to] = direction === "canAsk" ? ([external, native] as const) : ([native, external] as const);
  if (!(await callableAgents(db, orgId, from, [to])).has(to)) return null;
  const proof =
    direction === "canAsk"
      ? sql`${version} || '/' || ${readersSql(sql`peer_run.org_id`, sql`peer_channel.id`)}`
      : version;
  const [row] = rowsOf<{ version: string }>(
    await db.execute(sql`select ${proof} as version
    ${sourceSql(direction, sql`${orgId}::uuid`, sql`${external}::uuid`, sql`${native}::uuid`, sql`${runId}::uuid`)}
    and peer_request.id=${origin.messageId}::uuid and peer_channel.id=${origin.channelId}::uuid and peer_request.author_user_id=${source.personId}`),
  );
  return row?.version ?? null;
}

// Compare a digest, never copy channel rosters into consultation messages or event payloads.
const readersSql = (org: SQL, channel: SQL) => sql`(select
  encode(sha256(convert_to(array_to_json(array_agg(pa.user_id order by pa.user_id))::text, 'UTF8')), 'hex')
  from ${anchorReadersSql(org, channel)} pa)`;

export function peerCopyReadableSql(agentId: SQL, org: SQL, messageId: SQL, meta: SQL) {
  const copy = sql`(${meta}->'consultation')`;
  return sql<boolean>`exists (select 1 from agent_consultations pq where pq.org_id=${org}
    and pq.message_id=${messageId} and pq.id::text=${copy}->>'id' and pq.target_agent_id=${agentId}
    and pq.status='open' and pq.expires_at>now()
    and exists (select 1 ${sourceSql("canBeAskedBy", sql`pq.org_id`, sql`pq.target_agent_id`, sql`pq.asker_agent_id`, sql`pq.asker_run_id`)}
      and peer_request.author_user_id=pq.for_user_id and ${version}=${copy}->>'grant'
      and ${readersSql(sql`pq.org_id`, sql`peer_channel.id`)}=${copy}->>'readers'
      and ${copy}->'origins'=jsonb_build_array(jsonb_build_object('channelId',peer_channel.id,'messageId',peer_request.id))))`;
}

/** Evaluate an outgoing list as one query, including channel membership and audience changes. */
export async function allowedContacts(
  db: Executor,
  orgId: string,
  run: string,
  external: string,
  user: string,
  ids: string[],
) {
  if (!ids.length) return [];
  const eligible = await callableAgents(db, orgId, external, ids);
  if (!eligible.size) return [];
  return rowsOf<{ id: string }>(
    await db.execute(sql`select candidate.id from agents candidate
    where candidate.org_id=${orgId}::uuid and candidate.id=any(${`{${[...eligible].join(",")}}`}::uuid[])
      and exists (select 1 ${sourceSql("canAsk", sql`${orgId}::uuid`, sql`${external}::uuid`, sql`candidate.id`, sql`${run}::uuid`)}
        and peer_request.author_user_id=${user})`),
  ).map((row) => row.id);
}

/** Bind the answer to this conversation's readers. Never send the roster to the external service. */
export async function audienceDigest(db: Executor, orgId: string, origins: readonly ConsultationOrigin[]) {
  const channel = origins[0]?.channelId;
  if (!channel || origins.length !== 1) return null;
  const [row] = rowsOf<{ digest: string | null }>(
    await db.execute(sql`select ${readersSql(sql`${orgId}::uuid`, sql`${channel}::uuid`)} as digest`),
  );
  return row?.digest ?? null;
}

/** Keep older membership-based conversations unchanged. Once marked, a copy cannot fall back to membership. */
export async function inboundConsent(
  db: Executor,
  question: { orgId: string; messageId: string; askerAgentId: string; askerRunId: string; targetAgentId: string },
) {
  const [row] = rowsOf<{
    unchanged: boolean;
    copy?: { grant?: string; readers?: string; origins: ConsultationOrigin[] };
  }>(
    await db.execute(sql`select meta->'consultation' as copy, deleted_at is null and edited_at is null as unchanged
    from messages where org_id=${question.orgId}::uuid and id=${question.messageId}::uuid`),
  );
  if (!row?.unchanged || !row.copy) return "revoked";
  if (!("grant" in row.copy)) return "legacy";
  if (!row.copy.grant || !Array.isArray(row.copy.origins)) return "revoked";
  if (!row.copy.readers || row.copy.readers !== (await audienceDigest(db, question.orgId, row.copy.origins)))
    return "revoked";
  const grant = await consultationGrant(
    db,
    question.orgId,
    question.askerRunId,
    question.targetAgentId,
    question.askerAgentId,
    "canBeAskedBy",
    row.copy.origins,
  );
  return grant && grant === row.copy.grant ? "current" : "revoked";
}

/** A private question confers no authority of its own. Bind its server-written link to the
 * original request, the live connection, the two agents and the audience of the answer. */
export function bindingKey(
  principal: string,
  generation: number | null,
  runId: string,
  target: string,
  version: string,
) {
  return sha256(JSON.stringify([principal, generation, runId, target, version]));
}

export async function currentExternalRequest(db: Executor, org: string, run: string, data: unknown) {
  const copy = data as {
    externalRequest?: { source: string; target: string; binding: string };
    origins: ConsultationOrigin[];
  };
  const ref = copy?.externalRequest;
  if (!ref?.source || !ref.target || !ref.binding || !Array.isArray(copy.origins)) return false;
  const version = await consultationGrant(db, org, run, ref.source, ref.target, "canAsk", copy.origins);
  if (!version) return false;
  const matches = (principal: string, generation: number | null) =>
    bindingKey(principal, generation, run, ref.target, version) === ref.binding;
  const connections = rowsOf<{ grant_id: string | null; generation: number | null; own: string | null }>(
    await db.execute(sql`select g.id grant_id, g.generation, null::text as own from app_grants g
      where g.org_id=${org}::uuid and g.agent_id=${ref.source}::uuid and g.revoked_at is null
        and 'read'=any(g.scopes) and 'write'=any(g.scopes)
      union all select null, null, token_hash from external_agents where org_id=${org}::uuid
        and agent_id=${ref.source}::uuid and token_hash is not null`),
  );
  const { tokenPrincipal } = await import("./principal");
  return connections.some((row) =>
    row.own ? matches(tokenPrincipal(ref.source, row.own), null) : matches(`grant:${row.grant_id}`, row.generation),
  );
}
