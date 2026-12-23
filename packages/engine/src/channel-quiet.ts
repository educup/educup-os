import { type Database, rowsOf, schema, sql } from "@agenteschat/db";
import { openConsultationsIn } from "./consultations";
import { visibleMessageSql } from "./personal-agents/activity";
import { activeRunsIn } from "./recovery";

const { agentRuns, agents, messageReactions, messages } = schema;

/** How long nothing has happened in a quiet conversation. The apps count on it (`QUIET_MS` in `@agenteschat/client`). */
export const QUIET_MS = 60_000;
/** The latest messages looked at: those an app reads again to catch up. */
const LATEST = 20;

/**
 * Whether nothing has happened in a conversation for `QUIET_MS`, as far as this person may see: none of its latest
 * messages was written, edited, deleted or reacted to since (a reaction taken back leaves no trace), no agent's run ended, and none works, waits or is asked there now. Said
 * as its events start to reach an app, whose page was read moments before: a quiet one left nothing out between the two.
 */
export async function channelQuiet(db: Database, userId: string, orgId: string, channelId: string): Promise<boolean> {
  const since = sql`now() - ${QUIET_MS} * interval '1 millisecond'`;
  const [row] = rowsOf<{ busy: boolean | string }>(
    await db.execute(sql`select
      exists (select 1 from (
          select ${messages.id} as id, greatest(${messages.createdAt}, ${messages.editedAt}, ${messages.deletedAt}) as changed_at
          from ${messages}
          where ${messages.orgId} = ${orgId}::uuid and ${messages.channelId} = ${channelId}::uuid and ${visibleMessageSql(userId)}
          order by ${messages.createdAt} desc limit ${LATEST}) latest
        where latest.changed_at > ${since}
          or exists (select 1 from ${messageReactions} mr where mr.org_id = ${orgId}::uuid and mr.message_id = latest.id
            and mr.created_at > ${since} and (mr.audience is null or ${userId} = any(mr.audience))))
      or exists (select 1 from ${agentRuns} r join ${agents} a on a.id = r.agent_id and a.org_id = r.org_id
        where r.org_id = ${orgId}::uuid and r.finished_at > ${since} and r.channel_id = ${channelId}::uuid
          and (a.scope = 'workspace' or a.owner_user_id = ${userId})) as busy`),
  );
  if (!row || row.busy === true || row.busy === "t") return false;
  const [runs, asked] = await Promise.all([
    activeRunsIn(db, orgId, channelId, userId),
    openConsultationsIn(db, orgId, channelId, new Date(), userId),
  ]);
  return runs.length === 0 && asked.length === 0;
}
