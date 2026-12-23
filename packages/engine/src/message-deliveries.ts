import { type Executor, rowsOf, sql } from "@agenteschat/db";
import type { MessageDelivery } from "./events";

/**
 * How far each of a workspace's messages got, in its words of now: when the first person got it, when the first read
 * it, and how many have. Only people's messages, not held to an audience, in a workspace that shares receipts; only the
 * people still in the conversation count. `viewerId`: those this person may see it of (they were there when the words
 * were written); null: all, each with who may (`readers`, empty otherwise), for the caller to tell each person theirs.
 */
export async function messageDeliveries(db: Executor, orgId: string, ids: readonly string[], viewerId: string | null) {
  if (!ids.length) return [];
  // Said of the messages and of their versions: a planner that knows little of the tables read every version of the
  // workspace to find these.
  const asked = sql`any(${sql.param([...ids])}::uuid[])`;
  const rows = rowsOf<{
    id: string;
    version: string;
    readers: string[] | null;
    delivered: string | null;
    seen: string | null;
    count: number;
  }>(
    await db.execute(sql`
   select m.id,v.version,${
     // A channel's messages in a row have the same readers, maybe a thousand: said once, where they change.
     viewerId === null
       ? sql`case when lag(v.readers) over (order by m.id) is distinct from v.readers then v.readers end`
       : sql`null`
   } as readers,
     min(r.delivered_at) delivered,min(r.read_at) seen,count(r.read_at)::int as count
   from messages m join message_versions v on v.org_id=m.org_id and v.message_id=m.id
     and v.version=date_trunc('milliseconds',coalesce(m.edited_at,m.created_at))
     and v.message_id=${asked}
   left join message_receipts r on r.org_id=v.org_id and r.message_id=v.message_id and r.version=v.version
     and exists(select 1 from channel_members cm join organization_members om on om.org_id=cm.org_id and om.user_id=cm.user_id
        join users u on u.id=cm.user_id and u.blocked_at is null and u.deletion_due_at is null
        where cm.channel_id=m.channel_id and cm.org_id=m.org_id and cm.user_id=r.user_id)
   where m.org_id=${orgId}::uuid and m.id=${asked} and m.deleted_at is null
    and m.author_type='person' and m.audience is null
    and ${viewerId === null ? sql`true` : sql`${viewerId}=any(v.readers)`}
    and not exists(select 1 from receipt_preferences p where p.org_id=m.org_id and not p.enabled)
   group by m.id,v.version,v.readers order by m.id`),
  );
  const iso = (at: string | null) => (at ? new Date(at).toISOString() : null);
  let readers: string[] = [];
  return rows.map((r) => {
    readers = r.readers ?? readers;
    const delivery: MessageDelivery = { readCount: r.count, readAt: iso(r.seen), deliveredAt: iso(r.delivered) };
    return { id: r.id, version: iso(r.version) as string, readers, delivery };
  });
}
