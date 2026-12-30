import { and, eq, gte, inArray, isNull, sql } from "@agenteschat/db";
import { hasRight } from "@agenteschat/ui/support-access";
import { z } from "zod";
import { workspaceApi } from "./detail";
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
import { ProviderError } from "./provider";
import { caseJoin, pastDeadline } from "./queue";

const teamSnapshot = z.object({
  data: z
    .array(
      z.object({
        admin_id: z.union([z.string().regex(/^\d+$/), z.number().int().positive()]).transform(String),
        open: z.number().int().nonnegative(),
        snoozed: z.number().int().nonnegative(),
        idle: z.number().int().nonnegative(),
      }),
    )
    .max(5000),
});

/** Provider counters belong to an Intercom team, not to internal assignments.
 * Only on explicit request, for one of this supervisor's accessible queues. */
export async function liveTeamMetrics(deps: SupportDeps, s: Actor, team: unknown, signal?: AbortSignal) {
  const id = parse(z.string().regex(/^\d{1,32}$/), team);
  const { policy, installation } = await authorizeSupport(deps.db, s);
  if (policy.deskRole !== "supervisor" || !hasRight(policy, "teamReports") || !policy.queueIds.includes("team:" + id))
    throw missing();
  const api = await workspaceApi(deps, s, installation.region);
  const validate = async () => {
    const current = await authorizeSupport(deps.db, s);
    if (
      current.installation.revision !== installation.revision ||
      !hasRight(current.policy, "teamReports") ||
      !current.policy.queueIds.includes("team:" + id)
    )
      throw stale();
  };
  try {
    const result = teamSnapshot.safeParse(await api("/teams/" + id + "/metrics", { signal }));
    if (!result.success) throw new ProviderError(502);
    await validate();
    return {
      available: true,
      asOf: new Date(),
      rows: result.data.data.map(({ admin_id, open, idle, snoozed }) => ({ admin: admin_id, open, idle, snoozed })),
    };
  } catch (e) {
    if (!(e instanceof ProviderError) || ![403, 404].includes(e.status)) throw e;
    await validate();
    return { available: false };
  }
}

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
  // One scan for the headline values, rolling intervals, channel mix and score
  // distribution. Every visible conversation contributes once, by last update.
  const coverage = Math.min(days, settings.historyDays);
  const stepDays = coverage <= 7 ? 1 : Math.ceil(coverage / 6);
  const step = stepDays * 86400000;
  const spans = Array.from({ length: Math.ceil(coverage / stepDays) }, (_, i) => ({
    start: new Date(since.getTime() + i * step).toISOString(),
    end: new Date(Math.min(now.getTime(), since.getTime() + (i + 1) * step)).toISOString(),
  }));
  const activity = spans.map(
    ({ start, end }, i) =>
      sql`count(*) filter(where ${cases.updatedAt}>=${start}::timestamptz and ${cases.updatedAt} ${i === spans.length - 1 ? sql`<=` : sql`<`} ${end}::timestamptz)::int`,
  );
  const scores = [5, 4, 3, 2, 1].map((v) => sql`count(*) filter(where ${rating}=${v})::int`);
  const [totals] = team
    ? await deps.db
        .select({
          cases: sql<number>`count(*)::int`,
          segments: sql<number[]>`json_build_array(${sql.join(activity, sql`, `)})`,
          scores: sql<number[]>`json_build_array(${sql.join(scores, sql`, `)})`,
          chat: sql<number>`count(*) filter(where ${records.data}->>'channel' in ('chat','conversation','messenger'))::int`,
          email: sql<number>`count(*) filter(where ${records.data}->>'channel'='email')::int`,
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
          overdue: sql<number>`count(*) filter(where ${pastDeadline})::int`,
        })
        .from(cases)
        .innerJoin(records, caseJoin)
        .where(
          and(
            visible,
            eq(records.kind, "conversation"),
            gte(cases.updatedAt, since),
            sql`${cases.updatedAt}<=${now.toISOString()}::timestamptz`,
          ),
        )
    : [];
  if ((await authorizeSupport(deps.db, s)).installation.revision !== installation.revision) throw stale();
  const period = { rows, since, until: now, asOf: installation.lastSuccess };
  if (!totals) return { ...period, totals: undefined, insights: undefined };
  const { segments, scores: distribution, chat, email, ...summary } = totals;
  return {
    ...period,
    totals: summary,
    insights: {
      scores: distribution,
      activity: spans.map((v, i) => ({ ...v, count: segments[i] ?? 0 })),
      chat,
      email,
    },
  };
}
