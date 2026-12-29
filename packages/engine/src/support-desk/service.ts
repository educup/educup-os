import {
  and,
  asc,
  desc,
  type Executor,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  schema,
  sql,
  type Transaction,
} from "@agenteschat/db";
import { hasRight } from "@agenteschat/ui/support-access";
import { z } from "zod";
import { recordAudit } from "../audit";
import { ConflictError, ForbiddenError, NotFoundError } from "../errors";
import { openOrg } from "../standing";
import { type SupportAccount, sendAlert } from "../support-inbox";
import { supportConnectionActive } from "../support-visibility";
import type { Subject } from "./normalize";
import {
  type Actor,
  accountKey,
  accounts,
  authorizeCase,
  authorizeSupport,
  cases,
  installation,
  installs,
  links,
  missing,
  operations,
  operators,
  parse,
  records,
  type Settings,
  type SupportDeps,
  scoped,
  settingsSchema,
  stale,
  type Target,
  work,
} from "./policy";
import { committed, type Effects } from "./projection";
import { directorySchema } from "./provider";
import { caseJoin } from "./queue";
import {
  type Availability,
  asClock,
  availability,
  deadlines,
  type Service,
  status,
  updateClock,
} from "./service-clock";

const { presenceConnections: presence, users, organizationMembers: members, organizationMemberRoles: roles } = schema;
const assignable = (p: Settings["mappings"][number]) =>
  !!p.deskRole && p.grants.includes("read") && p.grants.includes("reply");
const activeWhere = (s: SupportAccount) =>
  and(
    scoped(cases, s),
    eq(cases.state, "open"),
    isNull(cases.reconcileToken),
    sql`not starts_with(${cases.externalId},'ticket:')`,
  );
const preference = (s: SupportAccount) =>
  and(scoped(work, s), eq(work.externalId, ""), eq(work.kind, "availability"), eq(work.key, "current"));
type Configured = Settings & { service: Service };
function configured(settings: Settings): Configured {
  if (!settings.service) throw missing();
  return { ...settings, service: settings.service };
}
async function roster(db: Executor, s: SupportAccount, settings: Configured, now: Date) {
  const rows = await db
    .select({
      id: operators.userId,
      name: users.name,
      data: work.data,
      teams: operators.queueIds,
      admin: operators.providerAdminId,
      active: sql<boolean>`exists(select 1 from ${presence} where ${presence.orgId}=${s.orgId} and ${presence.userId}=${operators.userId} and not ${presence.away} and ${presence.seenAt}>${new Date(now.getTime() - 90000).toISOString()}::timestamptz)`,
    })
    .from(operators)
    .innerJoin(users, eq(users.id, operators.userId))
    .innerJoin(members, and(eq(members.orgId, operators.orgId), eq(members.userId, operators.userId)))
    .leftJoin(work, and(preference(s), eq(work.userId, operators.userId)))
    .where(and(scoped(operators, s), isNull(users.blockedAt), isNull(users.deletionDueAt)));
  const restrictions = settings.mappings.some((v) => v.roleIds.length)
    ? await db
        .select({ id: roles.userId, role: roles.roleId })
        .from(roles)
        .where(
          and(
            eq(roles.orgId, s.orgId),
            inArray(
              roles.userId,
              rows.map((r) => r.id),
            ),
          ),
        )
    : [];
  const counts = await db
    .select({
      id: cases.ownerId,
      load: sql<number>`count(*)::int`,
      last: sql<number>`coalesce(extract(epoch from max(${cases.ownerSince})),0)::float8`,
    })
    .from(cases)
    .where(and(activeWhere(s), isNotNull(cases.ownerId)))
    .groupBy(cases.ownerId);
  return rows.flatMap((row) => {
    const p = settings.mappings.find((t) => t.userId === row.id);
    if (
      !p ||
      !assignable(p) ||
      p.providerAdminId !== row.admin ||
      p.queueIds.some((q) => !row.teams.includes(q)) ||
      (p.roleIds.length && !restrictions.some((v) => v.id === row.id && p.roleIds.includes(v.role)))
    )
      return [];
    const profile: Availability = availability.safeParse(row.data).data ?? { mode: "auto" };
    const count = counts.find((v) => v.id === row.id);
    return [
      {
        id: row.id,
        name: row.name,
        profile,
        queues: p.queueIds,
        state: status(profile, now.getTime(), row.active, settings.service),
        load: count?.load ?? 0,
        last: count?.last ?? 0,
      },
    ];
  });
}
type Operator = Awaited<ReturnType<typeof roster>>[number];
export async function teamService(deps: SupportDeps, s: Actor, now = new Date()) {
  const { settings, policy, installation: entry } = await authorizeSupport(deps.db, s);
  const team = await roster(deps.db, s, configured(settings), now);
  const me = team.find((v) => v.id === s.userId);
  const visible = team.filter((v) => v.queues.some((k) => policy.queueIds.includes(k)));
  if ((await authorizeSupport(deps.db, s)).installation.revision !== entry.revision) throw stale();
  return {
    profile: me?.profile ?? { mode: "auto" },
    people: visible.map((v) => ({
      id: v.id,
      name: v.name,
      state: v.state,
      queues: v.queues.filter((k) => policy.queueIds.includes(k)),
      ...(v.id === s.userId || (hasRight(policy, "teamReports") && v.queues.every((k) => policy.queueIds.includes(k)))
        ? { load: v.load }
        : {}),
      full: v.load >= (settings.service?.capacity ?? 0),
    })),
  };
}
export async function setAvailability(deps: SupportDeps, s: Actor, input: unknown) {
  const data = parse(availability, input);
  await deps.db.transaction(async (tx) => {
    await installation(tx, s, true);
    const { policy, settings } = await authorizeSupport(tx, s);
    if (!settings.service || !assignable(policy)) throw missing();
    await tx
      .insert(work)
      .values({ ...accountKey(s), userId: s.userId, kind: "availability", key: "current", externalId: "", data })
      .onConflictDoUpdate({
        target: [work.orgId, work.connectionId, work.userId, work.externalId, work.kind, work.key],
        set: { data, updatedAt: new Date() },
      });
  });
  await committed(deps, s, [], "support.work.changed");
  return { saved: true };
}
const candidate = (v: Operator, queue: string, capacity: number) =>
  v.state === "available" && v.load < capacity && v.queues.includes(queue);
async function setOwner(
  tx: Transaction,
  s: SupportAccount,
  row: typeof cases.$inferSelect,
  subject: Subject,
  owner: Operator | null,
  c: Service,
  effects: Effects,
  now: Date,
  actor?: string,
) {
  const input = { ...accountKey(s), externalId: row.externalId, version: row.version };
  if (owner) await authorizeCase(tx, { ...input, userId: owner.id }, "reply");
  const clock = asClock(row.serviceClock) ?? updateClock(null, subject, c, now.getTime(), true);
  const [saved] = await tx
    .update(cases)
    .set({
      ownerId: owner?.id ?? null,
      ownerSince: now,
      version: row.version + 1,
      serviceClock: clock,
      ...deadlines(clock, c),
      slaSentAt: null,
      resolutionSentAt: null,
    })
    .where(
      and(
        scoped(cases, s),
        eq(cases.externalId, row.externalId),
        eq(cases.version, row.version),
        isNull(cases.reconcileToken),
      ),
    )
    .returning();
  if (!saved) throw stale();
  // Ownership has no bearing on the prompt, inbound message or provider version.
  // Keep both an existing reviewable suggestion and any outstanding model claim.
  await tx
    .update(work)
    .set({ data: sql`${work.data}||jsonb_build_object('version',${saved.version}::int)` })
    .where(
      and(
        scoped(work, s),
        eq(work.kind, "suggestion"),
        eq(work.externalId, row.externalId),
        sql`${work.data}->>'version'=${String(row.version)} and ${work.data}->>'state' in ('queued','started','ready')`,
      ),
    );
  if (owner && owner.id !== actor)
    await sendAlert(tx, s, saved, { userIds: [owner.id], reason: "assignment" }, effects);
  await recordAudit(tx, {
    orgId: s.orgId,
    actor: actor ? { type: "person", id: actor } : { type: "system", id: null },
    action: "support.routed",
    target: { type: "support_conversation", id: s.connectionId + "/" + row.externalId },
    details: { owner: owner?.id ?? null, previous: row.ownerId, automatic: !actor },
  });
  return { version: saved.version, externalId: saved.externalId };
}
export async function assignOwner(deps: SupportDeps, s: Target, raw: unknown, now = new Date()) {
  const { userId } = parse(z.object({ userId: z.string().min(1).max(256).nullable() }).strict(), raw);
  const effects: Effects = [];
  const result = await deps.db.transaction(async (tx) => {
    await installation(tx, s, true);
    const { settings, policy, item } = await authorizeCase(tx, s, "triage");
    const config = configured(settings);
    const c = config.service;
    if (!policy.deskRole || s.externalId.startsWith("ticket:") || item.state === "closed") throw missing();
    if (item.ownerId && item.ownerId !== s.userId && policy.deskRole !== "supervisor" && userId !== s.userId)
      throw new ForbiddenError();
    if (item.ownerId === userId) return { version: item.version, externalId: item.externalId };
    const team = await roster(tx, s, config, now);
    const owner = team.find((t) => t.id === userId);
    if (userId && (!owner || !owner.queues.includes(item.queueId))) throw missing();
    if (owner && owner.load >= c.capacity) throw new ConflictError("This operator is at capacity.");
    const [source] = await tx
      .select({ data: records.data })
      .from(cases)
      .innerJoin(records, caseJoin)
      .where(and(scoped(cases, s), eq(cases.externalId, s.externalId), eq(cases.version, s.version)));
    if (!source) throw stale();
    return setOwner(tx, s, item, source.data as Subject, owner ?? null, c, effects, now, s.userId);
  });
  await committed(deps, s, effects);
  return result;
}

// A single installation lock serializes assignment and capacity with both policy
// edits and other workers. No network request or provider change runs inside it.
export async function distribute(deps: SupportDeps, s: SupportAccount, now = new Date()) {
  const effects: Effects = [];
  const count = await deps.db.transaction(async (tx) => {
    const [entry] = await tx.select().from(installs).where(scoped(installs, s)).for("update", { skipLocked: true });
    if (!entry) return 0;
    const settings = parse(settingsSchema, entry.settings);
    if (!settings.service?.automatic) return 0;
    const c = settings.service;
    const [account] = await tx
      .select({ id: accounts.connectionId })
      .from(accounts)
      .innerJoin(schema.organizations, eq(schema.organizations.id, accounts.orgId))
      .where(
        and(
          scoped(accounts, s),
          eq(accounts.enabled, true),
          eq(accounts.complete, true),
          supportConnectionActive,
          openOrg,
        ),
      );
    if (!account) return 0;
    const shared = parse(directorySchema, entry.directory).me.id;
    const team = await roster(tx, s, configured(settings), now);
    const available = team.filter((t) => t.state === "available" && t.load < c.capacity);
    if (!available.length) return 0;
    const queues = [...new Set(available.flatMap((t) => t.queues))];
    if (!queues.length) return 0;
    const covered = team.filter((v) => v.state === "available").map((v) => v.id);
    const ready = await tx
      .select({ row: cases, data: records.data })
      .from(cases)
      .innerJoin(records, caseJoin)
      .where(
        and(
          activeWhere(s),
          inArray(cases.queueId, queues),
          or(isNull(cases.assigneeId), eq(cases.assigneeId, shared)),
          or(
            isNull(cases.ownerSince),
            sql`${cases.ownerSince}<${new Date(now.getTime() - 5 * 60000).toISOString()}::timestamptz`,
          ),
          or(isNull(cases.ownerId), sql`${cases.ownerId} not in ${covered}`),
          sql`(${records.data}->>'participated' is distinct from 'true' or ${records.data}->>'aiOutcome' in ('escalated','procedure_handoff','negative_feedback') or ${records.data}->>'lastAdmin' is not null)`,
          isNotNull(cases.slaDueAt),
          sql`${cases.serviceClock}->>'phase' in ('first','next')`,
          sql`(${cases.serviceClock}->>'waiting')::bigint <= ${now.getTime() - 30_000}`,
          sql`not exists(select 1 from ${operations} where ${scoped(operations, s)} and ${operations.externalId}=${cases.externalId} and ${operations.state} in ('uncertain','sending'))`,
          sql`not exists(select 1 from ${work} where ${scoped(work, s)} and ${work.externalId}=${cases.externalId} and ${work.kind}='presence' and ${work.expiresAt}>${now.toISOString()}::timestamptz and ${work.data}->>'mode' in ('reply','note'))`,
        ),
      )
      .orderBy(asc(cases.slaDueAt), asc(cases.externalId))
      .limit(120)
      .for("update", { of: cases, skipLocked: true });
    const contacts = [...new Set(ready.flatMap(({ data }) => (data as Subject).contacts))];
    const continuity = contacts.length
      ? await tx
          .select({ customer: links.targetId, id: cases.ownerId, queue: cases.queueId })
          .from(cases)
          .innerJoin(
            links,
            and(
              scoped(links, s),
              eq(links.externalId, cases.externalId),
              eq(links.kind, "contact"),
              inArray(links.targetId, contacts),
            ),
          )
          .where(
            and(
              scoped(cases, s),
              isNotNull(cases.ownerId),
              inArray(cases.queueId, queues),
              isNull(cases.reconcileToken),
            ),
          )
          .orderBy(desc(cases.ownerSince))
          .limit(1000)
      : [];
    let assigned = 0;
    for (const { row, data } of ready) {
      const item = data as Subject;
      const customer = item.contacts.length === 1 ? item.contacts[0] : null;
      const last = customer ? continuity.find((v) => v.customer === customer && v.queue === row.queueId)?.id : null;
      const candidates = available.filter((v) => candidate(v, row.queueId, c.capacity));
      candidates.sort(
        (a, b) =>
          Number(b.id === last) - Number(a.id === last) ||
          a.load - b.load ||
          a.last - b.last ||
          a.id.localeCompare(b.id),
      );
      const to = candidates[0];
      if (!to) continue;
      try {
        await setOwner(tx, s, row, item, to, c, effects, now);
      } catch (error) {
        if (error instanceof ForbiddenError || error instanceof NotFoundError) continue;
        throw error;
      }
      if (customer) continuity.unshift({ customer, id: to.id, queue: row.queueId });
      to.load++;
      to.last = now.getTime() / 1000;
      assigned++;
      if (assigned >= 25) break;
    }
    return assigned;
  });
  if (count) await committed(deps, s, effects);
  return count;
}
export async function distributeWork(deps: SupportDeps, now = new Date()) {
  const rows = await deps.db
    .select({ orgId: installs.orgId, connectionId: installs.connectionId })
    .from(installs)
    .innerJoin(accounts, and(eq(accounts.orgId, installs.orgId), eq(accounts.connectionId, installs.connectionId)))
    .where(
      and(
        eq(accounts.enabled, true),
        eq(accounts.complete, true),
        sql`${installs.settings}->'service'->>'automatic'='true'`,
      ),
    );
  let total = 0;
  for (const row of rows) total += await distribute(deps, row, now);
  return total;
}
