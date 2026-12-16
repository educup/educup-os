import { type SQL, schema, sql } from "@agenteschat/db";

const {
  supportAccounts: a,
  supportConversations: c,
  supportOperators: o,
  organizationMembers: m,
  organizations: g,
  users: u,
  notifications: n,
} = schema;

// The server supplies the recipient and case identity. A notice about an earlier version cannot follow a case into another queue.
export function supportRecipient(org: SQL, user: SQL, connection: SQL, id: SQL, version: SQL) {
  return sql`exists(select 1 from ${c}
join ${a} on ${a.orgId}=${c.orgId} and ${a.connectionId}=${c.connectionId}
join ${o} on ${o.orgId}=${a.orgId} and ${o.connectionId}=${a.connectionId}
join ${m} on ${m.orgId}=${o.orgId} and ${m.userId}=${o.userId}
join ${g} on ${g.id}=${m.orgId}
join ${u} on ${u.id}=${m.userId}
where ${a.enabled} and ${g.standing}='active' and ${g.deletionDueAt} is null
and ${u.blockedAt} is null and ${u.deletionDueAt} is null
and ${c.orgId}=${org} and ${o.userId}=${user}
and ${c.connectionId}::text=${connection} and ${c.externalId}=${id} and ${c.version}::text=${version}
and ${c.reconcileToken} is null and ${c.queueId}=any(${o.queueIds}))`;
}

export const supportNoticeVisible = sql`(not starts_with(${n.groupKey},'support:') or ${supportRecipient(sql`${n.orgId}`, sql`${n.userId}`, sql`(${n.source}->>'supportConnection')`, sql`(${n.source}->>'supportCase')`, sql`(${n.source}->>'supportVersion')`)})`;
