import { type Database, type SQL, schema, sql } from "@agenteschat/db";
import { UUID } from "./authority";

/** The channel cursor is a continuous prefix. Inbox can read an arbitrary subset beyond it. */
export function unreadInInboxSql(orgId: string, userId: string, channel: SQL, message: SQL) {
  return sql`not exists (select 1 from ${schema.inboxMessageReads} imr
    where imr.org_id = ${orgId}::uuid and imr.user_id = ${userId}
      and imr.channel_id = ${channel} and imr.message_id = ${message})`;
}

export type ReadSource = { source: Record<string, unknown>; priorMessageIds?: string[] };

export async function setInboxReads(db: Database, orgId: string, userId: string, rows: ReadSource[], read = true) {
  const pairs = rows.flatMap(({ source, priorMessageIds }) => {
    const channel = source.channelId;
    if (typeof channel !== "string" || !UUID.test(channel)) return [];
    return [...(priorMessageIds ?? []), source.messageId].flatMap((id) =>
      typeof id === "string" && UUID.test(id) ? [{ channel, id }] : [],
    );
  });
  if (!pairs.length) return false;
  const targets = sql`jsonb_to_recordset(${JSON.stringify(pairs)}::jsonb) as target(channel uuid, id uuid)`;
  // One statement for bulk actions. A channel may already be gone when an old item is handled.
  if (read) {
    await db.execute(sql`insert into ${schema.inboxMessageReads} (org_id,user_id,channel_id,message_id)
      select ${orgId}::uuid,${userId},target.channel,target.id from ${targets}
      join ${schema.channels} c on c.org_id = ${orgId}::uuid and c.id = target.channel
      on conflict do nothing`);
  } else {
    await db.execute(sql`delete from ${schema.inboxMessageReads} imr using ${targets}
      where imr.org_id = ${orgId}::uuid and imr.user_id = ${userId}
        and imr.channel_id = target.channel and imr.message_id = target.id`);
  }
  return true;
}
