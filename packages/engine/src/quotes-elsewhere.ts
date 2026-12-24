import { type SQL, schema, sql } from "@agenteschat/db";

const { channels, messages } = schema;

/** Who may have written a quoted message, as a DM's key names them. */
export const dmParty = (m: { authorUserId: string | null; authorAgentId: string | null }): string[] =>
  m.authorUserId ? [`u:${m.authorUserId}`] : m.authorAgentId ? [`a:${m.authorAgentId}`] : [];

/**
 * SQL: where a message of `channelId` can be quoted (ADR 0334): its own conversation, and the DMs of who wrote it
 * (`parties`, `dmParty`), where a private reply goes. Only what came after `since`, the quoted message's own time: a
 * quote is never older than what it quotes.
 */
export const mayQuoteSql = (from: { orgId: string; channelId: string; parties: readonly string[]; since: Date }): SQL =>
  sql`(${messages.createdAt} >= ${from.since.toISOString()}::timestamptz and (${messages.channelId} = ${from.channelId}::uuid
    ${
      from.parties.length > 0
        ? sql`or ${messages.channelId} in (select dm.id from ${channels} dm where dm.org_id = ${from.orgId}::uuid
            and dm.kind = 'dm' and string_to_array(dm.dm_key, '|') && ${sql.param([...new Set(from.parties)])}::text[])`
        : sql``
    }))`;
