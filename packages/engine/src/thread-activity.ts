import { type Database, rowsOf, schema, sql } from "@agenteschat/db";
import { quietNoticeSql, repliesCountSql } from "./notices";

const { messages, threads, threadActivity } = schema;

/** A thread whose kept row (`thread_activity`, ADR 0332) isn't what its replies say; null where one of them has none. */
export interface ThreadDrift {
  rootId: string;
  kept: Record<string, unknown> | null;
  counted: Record<string, unknown> | null;
}

/**
 * Checks what is kept of each thread against its replies, counted one by one by the rules every other read goes by: the
 * threads that differ, at most `limit`, none when all is well. Reads every reply of the workspace (of the server without
 * `orgId`): for tests and for a person looking into a list that looks wrong, never for a request.
 */
export async function threadActivityDrift(
  db: Database,
  { orgId, limit = 20 }: { orgId?: string; limit?: number } = {},
): Promise<ThreadDrift[]> {
  const mine = (org: ReturnType<typeof sql>) => (orgId ? sql`${org} = ${orgId}::uuid` : sql`true`);
  const rows = rowsOf<{ root_id: string; kept: ThreadDrift["kept"]; counted: ThreadDrift["counted"] }>(
    await db.execute(sql`with shown as (
        select m.* from ${messages} m where m.thread_id is not null and m.deleted_at is null and ${mine(sql`m.org_id`)}
          and not ${quietNoticeSql(sql`m.meta`)} and m.meta->>'mediaAfter' is null
      ), replied as (
        select m.thread_id as root_id, m.org_id, m.channel_id, ${repliesCountSql(sql`m.meta`)} as replies,
          (array_agg(m.id order by m.created_at desc, m.id desc))[1] as last_id, max(m.created_at) as last_at,
          array(select distinct x from unnest(array_agg(case when m.author_type = 'person'
            then 'person:' || m.author_user_id else m.author_type || ':' || m.author_agent_id end)) x
            where x is not null order by x) as participants
        from shown m group by m.thread_id, m.org_id, m.channel_id
      ), counted as (
        select coalesce(r.root_id, t.root_message_id) as root_id, coalesce(r.org_id, t.org_id) as org_id,
          coalesce(r.channel_id, t.channel_id) as channel_id, coalesce(r.replies, 0) as replies, r.last_id,
          coalesce(r.last_at, (select root.created_at from ${messages} root where root.id = t.root_message_id)) as last_at,
          coalesce(r.participants, '{}') as participants,
          (select root.created_at from ${messages} root where root.id = coalesce(r.root_id, t.root_message_id)) as root_at,
          coalesce((select jsonb_build_array(case when root.author_type = 'person' then 'person:' || root.author_user_id
              else root.author_type || ':' || root.author_agent_id end, root.meta->'routine' is not null,
              root.thread_id is not null or (root.deleted_at is not null and root.meta->'messageDeleted' is distinct from 'true'::jsonb))
            from ${messages} root where root.id = coalesce(r.root_id, t.root_message_id)), '[null, false, true]') as root
        from replied r full join (select * from ${threads} s where ${mine(sql`s.org_id`)}) t on t.root_message_id = r.root_id
      ), kept as (
        select a.root_message_id as root_id, a.org_id, a.channel_id, a.replies + cardinality(a.talks) as replies,
          a.last_reply_id as last_id, a.last_at, array(select x from unnest(a.participants) x order by x) as participants, a.root_at,
          jsonb_build_array(a.root_author, a.root_routine, a.root_gone) as root
        from ${threadActivity} a where ${mine(sql`a.org_id`)}
      )
      select coalesce(c.root_id, k.root_id) as root_id, to_jsonb(k) as kept, to_jsonb(c) as counted
      from (select * from counted where last_at is not null) c full join kept k on k.root_id = c.root_id
      where to_jsonb(k) is distinct from to_jsonb(c) limit ${limit}`),
  );
  const record = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v) as ThreadDrift["kept"];
  return rows.map((r) => ({ rootId: r.root_id, kept: record(r.kept), counted: record(r.counted) }));
}
