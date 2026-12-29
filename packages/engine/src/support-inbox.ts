import {
  and,
  type Database,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  schema,
  sql,
  type Transaction,
} from "@agenteschat/db";
import type { NotificationDeps } from "./notifications";
import { assertActiveMembership, getMembership } from "./organizations";
import { openOrg } from "./standing";
import { supportConnectionActive, supportOperatorActive, supportRecipient } from "./support-visibility";

const { supportAccounts: a, supportOperators: o, supportConversations: c, supportReads: r, supportEvents: e } = schema;
export type SupportAccount = { orgId: string; connectionId: string };
type Operator = SupportAccount & { userId: string };
export type CaseSummary = {
  assigneeId?: string | null;
  waitingSince?: Date | null;
  externalId: string;
  queueId: string;
  title: string;
  updatedAt: Date;
  state: string;
};
export type SupportPage = { items: CaseSummary[]; next: string | null };
const account = (s: SupportAccount) =>
  and(eq(a.orgId, s.orgId), eq(a.connectionId, s.connectionId), eq(a.enabled, true), supportConnectionActive);
const access = (s: Operator) =>
  and(
    eq(o.orgId, s.orgId),
    eq(o.connectionId, s.connectionId),
    eq(o.userId, s.userId),
    supportOperatorActive,
    isNull(c.reconcileToken),
    sql`${c.queueId} = any(${o.queueIds})`,
  );

const identity = (s: SupportAccount, id: string) =>
  and(eq(c.orgId, s.orgId), eq(c.connectionId, s.connectionId), eq(c.externalId, id));
type Effects = Array<(deps: NotificationDeps) => Promise<void>>;
type Alert = { userIds: string[]; reason: "assignment" | "sla" | "resolution"; pubsub?: NotificationDeps["pubsub"] };
export async function sendAlert(tx: Transaction, s: SupportAccount, item: CaseSummary, alert: Alert, effects: Effects) {
  const { notify } = await import("./notifications");
  const [row] = await tx.select().from(c).where(identity(s, item.externalId));
  if (!row) throw new Error("Missing support projection");
  const ids = [...new Set(alert.userIds)];
  const named = tx
    .select({ id: o.userId })
    .from(o)
    .where(and(eq(o.orgId, s.orgId), eq(o.connectionId, s.connectionId), inArray(o.userId, ids)))
    .as("recipient");
  const recipients = await tx
    .select({ id: named.id })
    .from(named)
    .where(
      supportRecipient(
        sql`${s.orgId}`,
        sql`${named.id}`,
        sql`${s.connectionId}`,
        sql`${item.externalId}`,
        sql`${String(row.version)}`,
        true,
      ),
    );
  const delivered = await notify(
    { db: tx, afterCommit: (effect) => effects.push(effect) },
    {
      orgId: s.orgId,
      userIds: recipients.map((r) => r.id),
      kind: "alert",
      groupKey: `support:${alert.reason}:${s.connectionId}:${item.externalId}:${row.version}`,
      source: {
        label:
          alert.reason === "resolution"
            ? "Intercom · Resolution"
            : alert.reason === "sla"
              ? "Intercom SLA"
              : "Intercom",
        supportConnection: s.connectionId,
        supportCase: item.externalId,
        supportVersion: row.version,
      },
      latest: { reason: alert.reason !== "assignment" ? "warning" : "info" },
    },
  );

  return delivered.length;
}
async function mapped(tx: Transaction, s: SupportAccount, admin: string) {
  const rows = await tx
    .select({ userId: o.userId })
    .from(o)
    .where(and(eq(o.orgId, s.orgId), eq(o.connectionId, s.connectionId), eq(o.providerAdminId, admin)));
  return rows.map((r) => r.userId);
}

async function save(
  tx: Transaction,
  s: SupportAccount,
  item: CaseSummary,
  options?: {
    token?: string;
    authoritative?: boolean;
    quiet?: boolean;
    effects: Effects;
    minutes: number | null;
    alert?: Alert;
  },
) {
  const { externalId, title, queueId, state, updatedAt, assigneeId = null, waitingSince = null } = item;
  const token = options?.token;
  if (
    !queueId ||
    !externalId ||
    !state ||
    !Number.isFinite(updatedAt.getTime()) ||
    (waitingSince && !Number.isFinite(waitingSince.getTime()))
  )
    throw new Error("Invalid support conversation");
  const key = identity(s, externalId);
  const values = { title, queueId, state, updatedAt, assigneeId, waitingSince };
  const inserted = token
    ? []
    : await tx
        .insert(c)
        .values({ orgId: s.orgId, connectionId: s.connectionId, externalId, ...values })
        .onConflictDoNothing()
        .returning();
  const [old] = inserted.length ? inserted : await tx.select().from(c).where(key).for("update");
  if (!old || updatedAt < old.updatedAt || (token && old.reconcileToken !== token)) return false;
  const assigned = !!assigneeId && (inserted.length > 0 || old.assigneeId !== assigneeId);
  const sameWait = old.waitingSince?.getTime() === waitingSince?.getTime();
  const changed =
    !!inserted.length ||
    options?.authoritative === true ||
    old.title !== title ||
    old.state !== state ||
    old.queueId !== queueId ||
    old.assigneeId !== assigneeId ||
    !sameWait;
  if (!options?.authoritative && !inserted.length && !token && updatedAt.getTime() === old.updatedAt.getTime()) {
    if (changed || old.reconcileToken)
      await tx
        .update(c)
        .set({ reconcileToken: crypto.randomUUID(), reconcileLive: old.reconcileLive || !!options })
        .where(key);
    return false;
  }
  const live = options && !options.quiet && (token ? old.reconcileLive : true);
  const minutes = options?.minutes;
  const active = state === "open" && waitingSince && assigneeId;
  const due =
    live && active && changed && minutes && minutes > 0 ? new Date(waitingSince.getTime() + minutes * 60000) : null;
  await tx
    .update(c)
    .set({
      ...values,
      version: old.version + Number(!inserted.length && changed),
      reconcileToken: null,
      reconcileLive: false,
      slaDueAt: active ? (due ?? (sameWait ? old.slaDueAt : null)) : null,
      slaSentAt: sameWait || old.serviceClock ? old.slaSentAt : null,
    })
    .where(key);
  if (live && changed && options) {
    const alert =
      assigned && assigneeId
        ? { reason: "assignment" as const, userIds: await mapped(tx, s, assigneeId) }
        : options.alert;
    if (alert?.userIds.length) await sendAlert(tx, s, item, alert, options.effects);
  }
  return changed;
}

/** The timer runs on local rows only. No polling, backfill or external send runs here. */
/** A complete read, fenced by the installation lease and the normalized record digest.
 * Part changes bump the version even when two replies share a provider timestamp. */
export function projectSupportCase(
  tx: Transaction,
  s: SupportAccount,
  item: CaseSummary,
  effects: Effects,
  live: boolean,
  minutes: number | null,
) {
  return save(tx, s, item, { authoritative: true, quiet: !live, effects, minutes });
}

export async function sweepSupportDeadlines(db: Database, pubsub?: NotificationDeps["pubsub"], now = new Date()) {
  const accounts = await db
    .select({ orgId: a.orgId, connectionId: a.connectionId })
    .from(a)
    .innerJoin(schema.organizations, eq(schema.organizations.id, a.orgId))
    .where(
      and(
        eq(a.enabled, true),
        openOrg,
        supportConnectionActive,
        sql`${a.replySlaMinutes}>0`,
        sql`exists(select 1 from ${c} where ${c.orgId}=${a.orgId} and ${c.connectionId}=${a.connectionId}
and ${c.state}='open' and ${c.reconcileToken} is null and
((${c.slaDueAt}<=${now.toISOString()} and ${c.slaSentAt} is null)
or (${c.resolutionDueAt}<=${now.toISOString()} and ${c.resolutionSentAt} is null))
and (${c.ownerId} is not null or (${c.serviceClock} is null and ${c.assigneeId} is not null)))`,
      ),
    )
    .limit(50);
  let sent = 0;
  for (const s of accounts) sent += await processSupportDeadlines(db, s, now, pubsub);
  return sent;
}

export async function processSupportDeadlines(
  db: Database,
  s: SupportAccount,
  now: Date,
  pubsub?: NotificationDeps["pubsub"],
) {
  const effects: Effects = [];
  const count = await db.transaction(async (tx) => {
    const [active] = await tx.select().from(a).where(account(s)).for("share");
    if (!active?.replySlaMinutes || active.replySlaMinutes <= 0) return 0;
    const due = await tx
      .select()
      .from(c)
      .where(
        and(
          eq(c.orgId, s.orgId),
          eq(c.connectionId, s.connectionId),
          eq(c.state, "open"),
          isNull(c.reconcileToken),
          sql`(${c.ownerId} is not null or (${c.serviceClock} is null and ${c.assigneeId} is not null))`,
          or(
            and(isNull(c.slaSentAt), lte(c.slaDueAt, now)),
            and(isNull(c.resolutionSentAt), lte(c.resolutionDueAt, now)),
          ),
        ),
      )
      .orderBy(c.slaDueAt, c.externalId)
      .limit(50)
      .for("update", { skipLocked: true });
    let sent = 0;
    for (const item of due) {
      const userIds = item.ownerId ? [item.ownerId] : item.assigneeId ? await mapped(tx, s, item.assigneeId) : [];
      if (!userIds.length) continue;
      if (!item.slaSentAt && item.slaDueAt && item.slaDueAt <= now) {
        sent += await sendAlert(tx, s, item, { reason: "sla", userIds }, effects);
        await tx.update(c).set({ slaSentAt: now }).where(identity(s, item.externalId));
      }
      if (!item.resolutionSentAt && item.resolutionDueAt && item.resolutionDueAt <= now) {
        sent += await sendAlert(tx, s, item, { reason: "resolution", userIds }, effects);
        await tx.update(c).set({ resolutionSentAt: now }).where(identity(s, item.externalId));
      }
    }
    return sent;
  });
  await Promise.allSettled(effects.map((effect) => effect({ db, pubsub })));
  return count;
}

// The durable token remains after failed or stale reads. Another conflicting event invalidates an in-flight read.
export async function reconcileSupportCase(
  db: Database,
  s: SupportAccount,
  read: (id: string) => Promise<CaseSummary>,
  pubsub?: NotificationDeps["pubsub"],
) {
  const [pending] = await db
    .select({ id: c.externalId, token: c.reconcileToken })
    .from(c)
    .innerJoin(a, and(eq(c.orgId, a.orgId), eq(c.connectionId, a.connectionId)))
    .where(and(account(s), isNotNull(c.reconcileToken)))
    .orderBy(c.reconcileToken)
    .limit(1);
  if (!pending?.token) return false;
  const token = pending.token;
  const item = await read(pending.id);
  if (item.externalId !== pending.id) throw new Error("Unexpected support conversation");
  const effects: Effects = [];
  const changed = await db.transaction(async (tx) => {
    const [active] = await tx.select().from(a).where(account(s)).for("share");
    if (!active) return false;
    return save(tx, s, item, { token, effects, minutes: active.replySlaMinutes });
  });
  await Promise.allSettled(effects.map((effect) => effect({ db, pubsub })));
  return changed;
}

// Fetch outside the transaction. Only a worker holding the current checkpoint can commit this page.
export async function syncSupportPage(
  db: Database,
  s: SupportAccount,
  read: (cursor: string | null) => Promise<SupportPage>,
) {
  const [before] = await db.select().from(a).where(account(s));
  if (!before || before.complete) return false;
  const page = await read(before.cursor);
  if (page.next !== null && (!page.next || page.next === before.cursor)) throw new Error("Invalid support checkpoint");
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(a)
      .set({ cursor: page.next, generation: before.generation + 1, complete: page.next === null })
      .where(and(account(s), eq(a.generation, before.generation), eq(a.complete, false)))
      .returning();
    if (!rows.length) return false;
    for (const item of page.items) await save(tx, s, item);
    return true;
  });
}

// Only verified provider events reach this function. The receipt and projection share a transaction.
export async function applySupportEvent(
  db: Database,
  s: SupportAccount,
  eventId: string,
  item: CaseSummary,
  alert?: { userIds: string[]; reason: "assignment" | "sla"; pubsub?: NotificationDeps["pubsub"] },
) {
  if (!eventId) throw new Error("Missing event id");
  const effects: Array<(deps: NotificationDeps) => Promise<void>> = [];
  const changed = await db.transaction(async (tx) => {
    const [active] = await tx.select().from(a).where(account(s)).for("share");
    if (!active) return false;
    const receipt = await tx
      .insert(e)
      .values({ orgId: s.orgId, connectionId: s.connectionId, eventId })
      .onConflictDoNothing()
      .returning();
    if (!receipt.length) return false;
    return save(tx, s, item, { effects, minutes: active.replySlaMinutes, alert });
  });
  await Promise.allSettled(effects.map((effect) => effect({ db, pubsub: alert?.pubsub })));
  return changed;
}

export async function supportQueue(db: Database, s: Operator, before?: Pick<CaseSummary, "updatedAt" | "externalId">) {
  const member = await getMembership(db, s.userId, s.orgId, { fresh: true });
  if (!member) return [];
  assertActiveMembership(member);
  return db
    .select({
      externalId: c.externalId,
      title: c.title,
      state: c.state,
      updatedAt: c.updatedAt,
      version: c.version,
      canReadDetail: sql<boolean>`${a.restGrantAt} is not null`,
      unread: sql<boolean>`coalesce(${r.version},0)<${c.version}`,
    })
    .from(c)
    .innerJoin(a, and(eq(c.orgId, a.orgId), eq(c.connectionId, a.connectionId)))
    .innerJoin(o, and(eq(o.orgId, a.orgId), eq(o.connectionId, a.connectionId)))
    .leftJoin(
      r,
      and(
        eq(r.orgId, c.orgId),
        eq(r.connectionId, c.connectionId),
        eq(r.externalId, c.externalId),
        eq(r.userId, s.userId),
      ),
    )
    .where(
      and(
        account(s),
        access(s),
        sql`not exists(select 1 from ${schema.supportInstallations} i where i.org_id=${a.orgId} and i.connection_id=${a.connectionId})`,
        before
          ? or(
              lt(c.updatedAt, before.updatedAt),
              and(eq(c.updatedAt, before.updatedAt), lt(c.externalId, before.externalId)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(c.updatedAt), desc(c.externalId))
    .limit(50);
}

export async function readSupportCase(db: Database, s: Operator, externalId: string, version: number) {
  return db.transaction(async (tx) => {
    const member = await getMembership(tx, s.userId, s.orgId, { fresh: true });
    if (!member) return false;
    assertActiveMembership(member);
    const [visible] = await tx
      .select({ version: c.version })
      .from(c)
      .innerJoin(a, and(eq(c.orgId, a.orgId), eq(c.connectionId, a.connectionId)))
      .innerJoin(o, and(eq(o.orgId, a.orgId), eq(o.connectionId, a.connectionId)))
      .where(and(account(s), access(s), eq(c.externalId, externalId), eq(c.version, version)))
      .for("share");
    if (!visible) return false;
    await tx
      .insert(r)
      .values({ orgId: s.orgId, userId: s.userId, connectionId: s.connectionId, externalId, version })
      .onConflictDoUpdate({ target: [r.orgId, r.connectionId, r.externalId, r.userId], set: { version } });
    return true;
  });
}
