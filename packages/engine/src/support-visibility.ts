import { type SQL, schema, sql } from "@agenteschat/db";

import { openOrg } from "./standing";

const {
  connectorConnections: k,
  supportAccounts: a,
  supportConversations: c,
  supportOperators: o,
  organizationMembers: m,
  organizations: g,
  users: u,
  notifications: n,
} = schema;

// Discovery only. Opening the desk and every subsequent read still check live access.
export function supportLauncher(orgId: string, userId: string, manage: boolean) {
  return sql<boolean>`exists (
    select 1 from ${schema.supportInstallations} i
    join ${a} account on account.org_id=i.org_id and account.connection_id=i.connection_id
    where i.org_id=${orgId} and account.provider='intercom' and
    (${manage}::boolean or (account.enabled and exists (
      select 1 from ${o} op, jsonb_array_elements(i.settings->'mappings') p
      where op.org_id=i.org_id and op.connection_id=i.connection_id and op.user_id=${userId}
      and p->>'userId'=op.user_id and p->'grants' ? 'read'
      and (p->>'providerAdminId') is not distinct from op.provider_admin_id
      and jsonb_array_length(p->'queueIds')>0 and to_jsonb(op.queue_ids) @> (p->'queueIds')
      and (jsonb_array_length(p->'roleIds')=0 or exists(
        select 1 from ${schema.organizationMemberRoles} mr
        where mr.org_id=i.org_id and mr.user_id=op.user_id and p->'roleIds' ? mr.role_id::text
      ))
    )))
  )`;
}

// A linked REST grant expires on disconnect or reconnect, even if the support projection is still enabled.
export const supportConnectionActive = sql`(${a.restGrantAt} is null or exists(select 1 from ${k} where ${k.orgId}=${a.orgId} and ${k.id}=${a.connectionId}
 and ${k.status}='active' and ${k.ownerUserId} is null and ${k.revokedAt} is null and ${k.authType}='api_key'
 and ${k.resource} is null and ${k.composioAccountId} is null and ${k.serverUrl} in ('https://mcp.intercom.com/mcp','https://mcp.eu.intercom.com/mcp')
 and date_trunc('milliseconds',${k.updatedAt})=${a.restGrantAt}))`;

// The server supplies the recipient and case identity. A notice about an earlier version cannot follow a case into another queue.
export const supportOperatorActive = sql`not exists(
 select 1 from ${schema.supportInstallations} i where i.org_id=${o.orgId} and i.connection_id=${o.connectionId}
 and (not exists(select 1 from ${schema.supportCredentials} cr where cr.org_id=i.org_id and cr.connection_id=i.connection_id and cr.kind='workspace')
 or not exists(select 1 from jsonb_array_elements(i.settings->'mappings') p
 where p->>'userId'=${o.userId} and p->'grants' ? 'read'
 and (not starts_with(${c.externalId},'ticket:') or (p->'grants' ? 'tickets' and i.settings->>'includeTickets'='true'))
 and (jsonb_array_length(p->'roleIds')=0 or exists(select 1 from ${schema.organizationMemberRoles} mr where mr.org_id=i.org_id and mr.user_id=${o.userId} and p->'roleIds' ? mr.role_id::text)))))`;

export function supportRecipient(
  org: SQL,
  user: SQL,
  connection: SQL,
  id: SQL,
  version: SQL,
  notice: boolean | SQL = false,
) {
  return sql`exists(select 1 from ${c}
join ${a} on ${a.orgId}=${c.orgId} and ${a.connectionId}=${c.connectionId}
join ${o} on ${o.orgId}=${a.orgId} and ${o.connectionId}=${a.connectionId}
join ${m} on ${m.orgId}=${o.orgId} and ${m.userId}=${o.userId}
join ${g} on ${g.id}=${m.orgId}
join ${u} on ${u.id}=${m.userId}
where ${a.enabled} and ${supportConnectionActive} and ${supportOperatorActive} and ${openOrg}
and ${u.blockedAt} is null and ${u.deletionDueAt} is null
and ${c.orgId}=${org} and ${o.userId}=${user}
and ${c.connectionId}::text=${connection} and ${c.externalId}=${id} and ${c.version}::text=${version}
${notice ? sql`and (${c.ownerId}=${o.userId} or (${c.ownerId} is null and (${c.assigneeId} is null or ${o.providerAdminId}=${c.assigneeId})) or ${notice === true ? sql`false` : notice})` : sql``}
and ${c.reconcileToken} is null and ${c.queueId}=any(${o.queueIds}))`;
}

export const supportNoticeVisible = () =>
  sql`(not starts_with(${n.groupKey},'support:') or ${supportRecipient(sql`${n.orgId}`, sql`${n.userId}`, sql`(${n.source}->>'supportConnection')`, sql`(${n.source}->>'supportCase')`, sql`(${n.source}->>'supportVersion')`, sql`(starts_with(${n.groupKey},'support:mention:') and exists(select 1 from ${schema.supportInstallations} i, jsonb_array_elements(i.settings->'mappings') p where i.org_id=${o.orgId} and i.connection_id=${o.connectionId} and p->>'userId'=${o.userId} and p->'grants' ? 'chat'))`)})`;
