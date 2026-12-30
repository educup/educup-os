import { and, asc, desc, eq, gt, isNotNull, isNull, lt, or, type SQL, schema, sql } from "@agenteschat/db";
import { hasRight } from "@agenteschat/ui/support-access";
import { z } from "zod";
import { readSupportCase } from "../support-inbox";
import type { Subject } from "./normalize";
import {
  type Actor,
  authorizeCase,
  authorizeSupport,
  cases,
  id,
  links,
  missing,
  parse,
  queue,
  records,
  type SupportDeps,
  scoped,
  type Target,
  work,
} from "./policy";
import { directorySchema } from "./provider";

const { supportReads: reads, supportSearchPages: pages } = schema;
const attribute = z
  .string()
  .trim()
  .min(1)
  .max(150)
  .refine((name) => !["constructor", "prototype", "__proto__"].includes(name));
export const filters = z
  .object({
    view: z
      .enum([
        "mine",
        "all",
        "unassigned",
        "mentions",
        "created",
        "ai",
        "escalated",
        "human",
        "waiting",
        "unanswered",
        "priority",
        "favorites",
        "tickets",
      ])
      .default("all"),
    state: z.enum(["open", "closed", "snoozed", "all"]).default("open"),
    ticketState: z.string().max(100).optional(),
    sort: z.enum(["activity", "start", "waiting", "sla", "reply", "priority", "snooze"]).default("activity"),
    ascending: z.boolean().default(false),
    owner: z.string().min(1).max(256).optional(),
    team: queue.optional(),
    admin: id.optional(),
    tag: z.string().trim().min(1).max(240).optional(),
    tags: z.array(id).max(20).optional(),
    matchTags: z.enum(["any", "all"]).optional(),
    in: z.enum(["messages", "notes", "contacts", "metadata"]).optional(),
    dateField: z.enum(["activity", "start", "lastReply", "lastCustomer"]).optional(),
    orderByField: attribute.optional(),
    conditions: z
      .array(z.strictObject({ field: attribute, equals: z.string().max(2000).optional() }))
      .max(7)
      .optional(),
    field: attribute.optional(),
    equals: z.string().max(2000).optional(),
    columns: z.array(attribute).max(12).optional(),
    channel: z.string().max(100).optional(),
    priority: z.enum(["none", "low", "medium", "high", "urgent"]).optional(),
    query: z.string().trim().max(250).optional(),
    after: z.iso.datetime().optional(),
    before: z.iso.datetime().optional(),
    attachments: z.boolean().optional(),
    sla: z.enum(["hit", "missed", "active", "canceled", "overdue"]).optional(),
    unread: z.boolean().optional(),
    customerRating: z.enum(["rated", "none", "negative", "neutral", "positive"]).optional(),
    waitingFor: z.enum(["quarter", "hour", "day", "week"]).optional(),
  })
  .strict()
  .refine(({ after, before }) => !after || !before || Date.parse(after) <= Date.parse(before));
const request = filters.safeExtend({
  cursor: z
    .object({
      key: z.union([z.number().finite(), z.string().max(2000), z.boolean()]).nullable(),
      id: z.string().max(140),
    })
    .optional(),
  limit: z.number().int().min(1).max(100).default(50),
});
const data = records.data;
export const caseJoin = and(
  eq(cases.orgId, records.orgId),
  eq(cases.connectionId, records.connectionId),
  eq(records.deleted, false),
  sql`${cases.externalId}=case when ${records.kind}='ticket' then 'ticket:'||${records.externalId} else ${records.externalId} end`,
  sql`${records.kind} in ('ticket','conversation')`,
);
// Scope each set once so the first-page aggregates can count the same
// conversations as the corresponding views without querying per row. A case
// with several mentions still counts once. The outer query enforces queues.
const favoritesOf = (s: Actor) =>
  sql`${cases.externalId} in (select ${work.externalId} from ${work} where ${scoped(work, s)}
    and ${work.kind}='favorite' and ${work.userId}=${s.userId})`;
const mentioned = (s: Actor) =>
  sql`${cases.externalId} in (select ${work.externalId} from ${work} where ${scoped(work, s)}
    and ${work.kind}='chat' and ${work.shared} and ${work.data}->'mentions' ? ${s.userId})`;
const openedBy = (s: Actor) => {
  const ops = schema.supportOperations;
  return sql`${records.externalId} in (select ${ops.providerId} from ${ops} where ${scoped(ops, s)}
    and ${ops.userId}=${s.userId} and ${ops.action} in ('create','convert','outbound') and ${ops.state}='done')`;
};
const unread = sql<boolean>`coalesce(${reads.version},0)<${cases.version}`;
// PostgreSQL LEAST ignores nulls. Count each open conversation once, even when
// both clocks have expired. Keep sort, filter and dashboard on the same clock.
const deadline = sql`case when ${cases.state}='open' then least(${cases.slaDueAt}, ${cases.resolutionDueAt}) end`;
export const pastDeadline = sql<boolean>`${deadline}<=now()`;
const due = sql<number>`extract(epoch from ${deadline})::float8`;
const order = {
  activity: sql<number>`extract(epoch from ${cases.updatedAt})::float8`,
  start: sql<number>`(${data}->>'created')::float8`,
  waiting: sql<number>`extract(epoch from ${cases.waitingSince})::float8`,
  sla: due,
  reply: sql<number>`(${data}->>'replySeconds')::float8`,
  priority: sql<number>`case ${data}->>'priority' when 'urgent' then 4 when 'high' then 3 when 'medium' then 2 when 'low' then 1 else 0 end`,
  snooze: sql<number>`(${data}->>'snooze')::float8`,
};
const visible = (s: Actor, queues: string[]) =>
  and(
    scoped(cases, s),
    isNull(cases.reconcileToken),
    sql`${cases.queueId} = any(array[${sql.join(
      queues.map((v) => sql`${v}`),
      sql`,`,
    )}]::text[])`,
  );
export const rowOf = (
  row: {
    data: unknown;
    externalId: string;
    version: number;
    unread: boolean;
    ownerId?: string | null;
    resolutionDueAt?: Date | null;
    phase?: string | null;
    slaDueAt: Date | null;
    favorite: boolean;
    key: number | string | boolean | null;
  },
  fields: boolean,
  columns: string[] = [],
) => {
  const d = row.data as Subject;
  return {
    externalId: row.externalId,
    version: row.version,
    unread: row.unread,
    favorite: row.favorite,
    ownerId: row.ownerId,
    resolutionDueAt: row.resolutionDueAt,
    phase: row.phase,
    slaDueAt: row.slaDueAt,
    title: d.title,
    state: d.state,
    kind: d.kind,
    updated: d.updated,
    created: d.created,
    waiting: d.waiting,
    snooze: d.snooze,
    priority: d.priority,
    channel: d.channel,
    originChannel: d.originChannel,
    rating: d.rating,
    lastReply: d.lastAdmin,
    lastCustomer: d.lastContact,
    tags: d.tags,
    ...(columns.length
      ? {
          fields: Object.fromEntries(
            columns.filter((k) => Object.hasOwn(d.attributes, k)).map((k) => [k, d.attributes[k]]),
          ),
        }
      : {}),
    admin: d.admin,
    team: d.queueId,
    preview: d.initial?.body.slice(0, 320) ?? "",
    customer: fields ? (d.initial?.author ?? null) : null,
    sla: d.sla,
    slaName: d.slaName,
    ticket: d.ticket
      ? { number: d.ticket.number, category: d.ticket.category, type: d.ticket.type, state: d.ticket.state }
      : null,
    ai: d.participated,
    aiOutcome: d.aiOutcome,
    replySeconds: d.replySeconds,
    closeSeconds: d.closeSeconds,
    attachments: d.hasAttachments,
  };
};

export async function searchQueue(deps: SupportDeps, s: Actor, input: unknown) {
  const f = parse(request, input);
  const access = await authorizeSupport(deps.db, s);
  const { policy, settings } = access;
  const tickets = f.view === "tickets";
  const contacts = settings.includeContacts && policy.grants.includes("contacts");
  if (tickets && (!settings.includeTickets || !policy.grants.includes("tickets"))) throw missing();
  const mine = settings.service
    ? eq(cases.ownerId, s.userId)
    : policy.providerAdminId
      ? eq(cases.assigneeId, policy.providerAdminId)
      : sql`false`;
  const vacant = settings.service ? isNull(cases.ownerId) : isNull(cases.assigneeId);
  const selected = f.orderByField
      ? sql<string | number | boolean>`${data}->'attributes'->${f.orderByField}::text`
      : order[f.sort],
    dir = f.ascending ? asc : desc,
    cmp = f.ascending ? gt : lt;
  const checks: (SQL | undefined)[] = [
    visible(s, policy.queueIds),
    eq(records.kind, tickets ? "ticket" : "conversation"),
  ];
  if (tickets) {
    if (f.ticketState) checks.push(eq(cases.state, f.ticketState));
  } else if (f.state !== "all") checks.push(eq(cases.state, f.state));
  if (f.owner) {
    if (!settings.service) throw missing();
    checks.push(eq(cases.ownerId, f.owner));
  }
  if (f.team) checks.push(eq(cases.queueId, f.team));
  if (f.admin) checks.push(eq(cases.assigneeId, f.admin));
  const date =
    f.dateField === "start"
      ? order.start
      : f.dateField === "lastReply"
        ? sql<number>`(${data}->>'lastAdmin')::float8`
        : f.dateField === "lastCustomer"
          ? sql<number>`(${data}->>'lastContact')::float8`
          : order.activity;
  if (f.after) checks.push(sql`${date} >= ${Date.parse(f.after) / 1000}`);
  if (f.before) checks.push(sql`${date} <= ${Date.parse(f.before) / 1000}`);
  const conditions = [...(f.conditions ?? []), ...(f.field ? [{ field: f.field, equals: f.equals }] : [])];
  for (const { field, equals } of conditions)
    checks.push(
      equals === undefined
        ? sql`${data}->'attributes' ? ${field}`
        : sql`${data}->'attributes'->>${field}::text = ${equals}`,
    );
  if (f.tag)
    checks.push(
      sql`exists(select 1 from jsonb_array_elements(${data}->'tags') tag where tag->>'id'=${f.tag} or lower(tag->>'name')=lower(${f.tag}))`,
    );
  if (f.tags?.length) {
    const tags = f.tags.map((id) => sql`${data}->'tags' @> ${JSON.stringify([{ id }])}::jsonb`);
    checks.push(f.matchTags === "all" ? and(...tags) : or(...tags));
  }
  if (f.channel) checks.push(sql`${data}->>'channel'=${f.channel}`);
  if (f.attachments) checks.push(sql`${data}->>'hasAttachments'='true'`);
  if (f.priority) checks.push(sql`${data}->>'priority'=${f.priority}`);
  if (f.sla) checks.push(f.sla === "overdue" ? pastDeadline : sql`${data}->>'sla'=${f.sla}`);
  if (f.view !== "tickets" && f.customerRating) {
    const score = sql`(${data}->>'rating')::int`;
    const filters = {
      rated: sql`${score} is not null`,
      none: sql`${score} is null`,
      negative: sql`${score} between 1 and 2`,
      neutral: sql`${score}=3`,
      positive: sql`${score} between 4 and 5`,
    };
    checks.push(filters[f.customerRating]);
  }
  if (f.view !== "tickets" && f.waitingFor) {
    const minutes = { quarter: 15, hour: 60, day: 1440, week: 10080 }[f.waitingFor];
    checks.push(sql`${cases.state}='open' and ${cases.waitingSince} <= now() - ${minutes}::int * interval '1 minute'`);
  }
  if (f.unread) checks.push(unread);
  if (f.query) {
    const q = f.query.toLowerCase();
    const byContact = contacts
      ? sql`exists(select 1 from ${links} l join ${records} c on c.org_id=l.org_id and c.connection_id=l.connection_id and c.kind='contact' and c.external_id=l.target_id and not c.deleted
 where l.org_id=${cases.orgId} and l.connection_id=${cases.connectionId} and l.external_id=${cases.externalId} and l.kind='contact' and position(${q} in c.search)>0)`
      : undefined;
    const searchNotes = policy.grants.includes("note");
    const scope = f.in;
    const content = or(
      !scope || scope === "messages" ? sql`position(${q} in ${pages.messages})>0` : undefined,
      searchNotes && (!scope || scope === "notes") ? sql`position(${q} in ${pages.notes})>0` : undefined,
    );
    const history = content
      ? sql`exists(select 1 from ${pages} where ${scoped(pages, s)}
       and ${pages.kind}=${records.kind} and ${pages.externalId}=${records.externalId} and (${content}))`
      : undefined;
    checks.push(
      or(
        !scope || scope === "metadata" ? sql`position(${q} in ${records.search})>0` : undefined,
        !scope || scope === "contacts" ? byContact : undefined,
        history,
      ) ?? sql`false`,
    );
  }
  const favorite = favoritesOf(s);
  switch (f.view) {
    case "mine":
      checks.push(mine);
      break;
    case "created":
      checks.push(openedBy(s));
      break;
    case "mentions":
      checks.push(mentioned(s));
      break;
    case "unassigned":
      checks.push(vacant);
      break;
    case "favorites":
      checks.push(favorite);
      break;
    case "priority":
      checks.push(sql`${data}->>'priority' in ('high','urgent')`);
      break;
    case "ai":
      checks.push(sql`${data}->>'participated'='true'`);
      break;
    case "escalated":
      checks.push(sql`${data}->>'aiOutcome' in ('escalated','procedure_handoff')`);
      break;
    case "human":
      checks.push(
        or(
          sql`${data}->>'aiOutcome' in ('escalated','procedure_handoff','negative_feedback')`,
          isNotNull(cases.waitingSince),
        ),
      );
      break;
    case "waiting":
      checks.push(
        and(
          isNull(cases.waitingSince),
          sql`(${data}->>'lastAdmin')::bigint>coalesce((${data}->>'lastContact')::bigint,0)`,
        ),
      );
      break;
    case "unanswered":
      checks.push(isNotNull(cases.waitingSince));
      break;
  }
  const cursor = f.cursor;
  if (cursor) {
    const idAfter = cmp(cases.externalId, cursor.id);
    if (!f.orderByField && cursor.key !== null && typeof cursor.key !== "number") throw missing();
    const bound = f.orderByField ? sql`${JSON.stringify(cursor.key)}::jsonb` : sql`${cursor.key}::float8`;
    checks.push(
      cursor.key === null
        ? and(isNull(selected), idAfter)
        : or(isNull(selected), cmp(selected, bound), and(eq(selected, bound), idAfter)),
    );
  }
  // Scope the inbox totals to the operator's queues and selected state, before search and pagination.
  // Ticket workflows use their own states and require a separate grant.
  const canSeeTickets = settings.includeTickets && policy.grants.includes("tickets");
  const conversation = and(eq(records.kind, "conversation"), f.state === "all" ? undefined : eq(cases.state, f.state));
  const count = (test?: SQL) => sql<number>`count(*) filter(where ${and(conversation, test)})::int`;
  const [counts] = cursor
    ? []
    : await deps.db
        .select({
          all: count(),
          mentions: count(mentioned(s)),
          created: count(openedBy(s)),
          favorites: count(favorite),
          unassigned: count(vacant),
          unanswered: count(isNotNull(cases.waitingSince)),
          ...(settings.service || policy.providerAdminId ? { mine: count(mine) } : {}),
          ...(policy.useSharedSender
            ? { sharedInbox: count(eq(cases.assigneeId, parse(directorySchema, access.installation.directory).me.id)) }
            : {}),
          ...(canSeeTickets ? { tickets: sql<number>`count(*) filter(where ${records.kind}='ticket')::int` } : {}),
        })
        .from(cases)
        .innerJoin(records, caseJoin)
        .where(and(visible(s, policy.queueIds), canSeeTickets ? undefined : eq(records.kind, "conversation")));
  const rows = await deps.db
    .select({
      data,
      externalId: cases.externalId,
      version: cases.version,
      unread,
      ownerId: cases.ownerId,
      resolutionDueAt: cases.resolutionDueAt,
      phase: sql<string | null>`${cases.serviceClock}->>'phase'`,
      slaDueAt: cases.slaDueAt,
      favorite: sql<boolean>`${favorite}`,
      key: sql<number | string | boolean | null>`${selected}`,
    })
    .from(cases)
    .innerJoin(records, caseJoin)
    .leftJoin(reads, and(scoped(reads, s), eq(reads.externalId, cases.externalId), eq(reads.userId, s.userId)))
    .where(and(...checks))
    .orderBy(sql`${dir(selected)} nulls last`, dir(cases.externalId))
    .limit(f.limit + 1);
  if ((await authorizeSupport(deps.db, s)).installation.revision !== access.installation.revision) throw missing();
  const last = rows[f.limit - 1];
  return {
    ...(counts ? { counts } : {}),
    items: rows.slice(0, f.limit).map((r) => rowOf(r, contacts, f.columns)),
    next: last && rows.length > f.limit ? { key: last.key, id: last.externalId } : null,
    asOf: access.installation.lastSuccess,
    stale:
      !!access.installation.errorCode ||
      !access.installation.lastSuccess ||
      Date.now() - access.installation.lastSuccess.getTime() > 180000,
  };
}
/** Choices come only from records in queues this operator may currently open. */
export async function facets(deps: SupportDeps, s: Actor, tickets: boolean) {
  const { installation, policy, settings } = await authorizeSupport(deps.db, s);
  if (tickets && (!settings.includeTickets || !policy.grants.includes("tickets"))) throw missing();
  const where = and(visible(s, policy.queueIds), eq(records.kind, tickets ? "ticket" : "conversation"));
  const [row] = await deps.db
    .select({
      tags: sql<
        Array<{ id: string; name: string }>
      >`coalesce(jsonb_agg(distinct tag) filter(where tag is not null), '[]')`,
    })
    .from(cases)
    .innerJoin(records, caseJoin)
    .leftJoin(sql`lateral jsonb_array_elements(${data}->'tags') tag`, sql`true`)
    .where(where);
  const keys = await deps.db
    .selectDistinct({ key: sql<string>`jsonb_object_keys(${data}->'attributes')` })
    .from(cases)
    .innerJoin(records, caseJoin)
    .where(where)
    .limit(500);
  const channels = await deps.db
    .selectDistinct({ channel: sql<string>`${data}->>'channel'` })
    .from(cases)
    .innerJoin(records, caseJoin)
    .where(where);
  if ((await authorizeSupport(deps.db, s)).installation.revision !== installation.revision) throw missing();
  return {
    tags: [...new Map((row?.tags ?? []).map((tag) => [tag.id, tag])).values()].sort((a, b) =>
      a.name.localeCompare(b.name),
    ),
    attributes: keys
      .map((r) => r.key)
      .filter(Boolean)
      .sort(),
    channels: channels
      .map((r) => r.channel)
      .filter(Boolean)
      .sort(),
  };
}

export async function markRead(deps: SupportDeps, s: Target) {
  await authorizeCase(deps.db, s);
  return { read: await readSupportCase(deps.db, s, s.externalId, s.version) };
}
export async function workload(deps: SupportDeps, s: Actor) {
  const { policy, installation: entry } = await authorizeSupport(deps.db, s);
  if (!hasRight(policy, "teamReports")) throw missing();
  const rows = await deps.db
    .select({
      team: cases.queueId,
      admin: cases.assigneeId,
      count: sql<number>`count(*)::int`,
      active: sql<number>`count(*) filter(where ${cases.state}='open')::int`,
      waiting: sql<number>`count(*) filter(where ${cases.state}='open' and ${cases.waitingSince} is not null)::int`,
      unowned: sql<number>`count(*) filter(where ${cases.state}='open' and ${cases.ownerId} is null)::int`,
      overdue: sql<number>`count(*) filter(where ${pastDeadline})::int`,
      medianReply: sql<number | null>`percentile_cont(0.5) within group (order by (${data}->>'replySeconds')::float8)`,
      medianClose: sql<number | null>`percentile_cont(0.5) within group (order by (${data}->>'closeSeconds')::float8)`,
    })
    .from(cases)
    .innerJoin(records, caseJoin)
    .where(and(visible(s, policy.queueIds), eq(records.kind, "conversation")))
    .groupBy(cases.queueId, cases.assigneeId);
  if ((await authorizeSupport(deps.db, s)).installation.revision !== entry.revision) throw missing();
  return { rows, asOf: entry.lastSuccess };
}

// Deep links carry an opaque provider id. Re-resolve membership and the current
// version, including a move to another queue, before disclosing even the title.
export async function currentCase(deps: SupportDeps, s: Actor, externalId: string) {
  const [item] = await deps.db
    .select({ version: cases.version })
    .from(cases)
    .where(and(scoped(cases, s), eq(cases.externalId, externalId)));
  if (!item) throw missing();
  await authorizeCase(deps.db, { ...s, ...item, externalId });
  return { externalId, version: item.version };
}
