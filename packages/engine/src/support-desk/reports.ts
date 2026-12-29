import { and, eq, gte, inArray, isNull, sql } from "@agenteschat/db";
import { hasRight } from "@agenteschat/ui/support-access";
import { z } from "zod";
import {
  type Actor,
  authorizeSupport,
  cases,
  missing,
  operations,
  parse,
  records,
  type SupportDeps,
  scoped,
  stale,
} from "./policy";
import { caseJoin } from "./queue";

// Local service and CSAT totals refer to conversations updated during the
// period. Only confirmed operations have a verifiable individual author.
export async function serviceReport(deps: SupportDeps, s: Actor, value: unknown, now = new Date()) {
  const days = parse(z.union([z.literal(7), z.literal(30), z.literal(90)]), value);
  const { policy, installation, settings } = await authorizeSupport(deps.db, s);
  if (!settings.service || !policy.deskRole) throw missing();
  const team = hasRight(policy, "teamReports");
  const since = new Date(now.getTime() - Math.min(days, settings.historyDays) * 86400000);
  const visible = and(scoped(cases, s), isNull(cases.reconcileToken), inArray(cases.queueId, policy.queueIds));
  const people = team
    ? settings.mappings
        .filter((p) => p.deskRole && p.queueIds.some((id) => policy.queueIds.includes(id)))
        .map((p) => p.userId)
    : [s.userId];
  const rows = await deps.db
    .select({
      id: operations.userId,
      replies: sql<number>`count(*) filter(where ${operations.action}='reply')::int`,
      notes: sql<number>`count(*) filter(where ${operations.action}='note')::int`,
      outbound: sql<number>`count(*) filter(where ${operations.action}='outbound')::int`,
      closed: sql<number>`count(*) filter(where ${operations.action}='close')::int`,
    })
    .from(operations)
    .innerJoin(cases, and(visible, eq(operations.externalId, cases.externalId)))
    .where(
      and(
        scoped(operations, s),
        inArray(operations.userId, people),
        eq(operations.state, "done"),
        gte(operations.createdAt, since),
      ),
    )
    .groupBy(operations.userId);
  const clock = cases.serviceClock;
  const rating = sql`(${records.data}->>'rating')::int`;
  const [totals] = team
    ? await deps.db
        .select({
          cases: sql<number>`count(*)::int`,
          stars: sql<number>`count(${rating})::int`,
          rating: sql<number | null>`avg(${rating})::float8`,
          positive: sql<number>`count(*) filter(where ${rating}>=4)::int`,
          replies: sql<number>`coalesce(sum((${clock}->>'replies')::int),0)::int`,
          timely: sql<number>`coalesce(sum((${clock}->>'onTime')::int),0)::int`,
          first: sql<number | null>`percentile_cont(0.5) within group (order by (${clock}->>'firstMs')::float8)`,
          resolution: sql<
            number | null
          >`percentile_cont(0.5) within group (order by (${clock}->>'accrued')::float8) filter(where ${clock}->>'phase'='resolved')`,
          resolved: sql<number>`count(*) filter(where ${clock}->>'phase'='resolved')::int`,
          onTarget: sql<number>`count(*) filter(where ${clock}->>'phase'='resolved' and (${clock}->>'accrued')::bigint<=${settings.service.resolution * 60_000})::int`,
          overdue: sql<number>`count(*) filter(where ${cases.slaDueAt}<=now() or ${cases.resolutionDueAt}<=now())::int`,
        })
        .from(cases)
        .innerJoin(records, caseJoin)
        .where(and(visible, eq(records.kind, "conversation"), gte(cases.updatedAt, since)))
    : [];
  if ((await authorizeSupport(deps.db, s)).installation.revision !== installation.revision) throw stale();
  return { rows, totals, since, asOf: installation.lastSuccess };
}
