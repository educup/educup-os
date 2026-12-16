import {
  and,
  type Database,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  schema,
  sql,
  type Transaction,
} from "@agenteschat/db";
import type { NotificationDeps } from "./notifications";
import { assertActiveMembership, getMembership } from "./organizations";
import { supportRecipient } from "./support-visibility";

const { supportAccounts: a, supportOperators: o, supportConversations: c, supportReads: r, supportEvents: e } = schema;
export type SupportAccount = { orgId: string; connectionId: string };
type Operator = SupportAccount & { userId: string };
export type CaseSummary = { externalId: string; queueId: string; title: string; updatedAt: Date; state: string };
export type SupportPage = { items: CaseSummary[]; next: string | null };
const account = (s: SupportAccount) =>
  and(eq(a.orgId, s.orgId), eq(a.connectionId, s.connectionId), eq(a.enabled, true));
const access = (s: Operator) =>
  and(
    eq(o.orgId, s.orgId),
    eq(o.connectionId, s.connectionId),
    eq(o.userId, s.userId),
    isNull(c.reconcileToken),
    sql`${c.queueId} = any(${o.queueIds})`,
  );

const identity = (s: SupportAccount, id: string) =>
  and(eq(c.orgId, s.orgId), eq(c.connectionId, s.connectionId), eq(c.externalId, id));
async function save(tx: Transaction, s: SupportAccount, item: CaseSummary, token?: string) {
  const { externalId, title, queueId, state, updatedAt } = item;
  if (!queueId || !externalId || !state || !Number.isFinite(updatedAt.getTime()))
    throw new Error("Invalid support conversation");
  const key = identity(s, externalId);
  if (!token) {
    const inserted = await tx
      .insert(c)
      .values({ orgId: s.orgId, connectionId: s.connectionId, externalId, title, queueId, state, updatedAt })
      .onConflictDoNothing()
      .returning();
    if (inserted.length) return true;
  }
  const [old] = await tx.select().from(c).where(key).for("update");
  if (!old || updatedAt < old.updatedAt || (token && token !== old.reconcileToken)) return false;
  const changed = old.title !== title || old.state !== state || old.queueId !== queueId;
  if (!token && updatedAt.getTime() === old.updatedAt.getTime()) {
    if (changed || old.reconcileToken) await tx.update(c).set({ reconcileToken: crypto.randomUUID() }).where(key);
    return false;
  }
  await tx
    .update(c)
    .set({ title, queueId, state, updatedAt, version: old.version + Number(changed), reconcileToken: null })
    .where(key);
  return changed;
}

// The durable token remains after failed or stale reads. Another conflicting event invalidates an in-flight read.
export async function reconcileSupportCase(
  db: Database,
  s: SupportAccount,
  read: (id: string) => Promise<CaseSummary>,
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
  return db.transaction(async (tx) => {
    const [active] = await tx.select().from(a).where(account(s)).for("share");
    if (!active) return false;
    return save(tx, s, item, token);
  });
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
    if (!(await save(tx, s, item))) return false;
    if (alert?.userIds.length) {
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
          ),
        );
      await notify(
        { db: tx, afterCommit: (effect) => effects.push(effect) },
        {
          orgId: s.orgId,
          userIds: recipients.map((r) => r.id),
          kind: "alert",
          groupKey: `support:${s.connectionId}:${item.externalId}:${row.version}`,
          source: {
            label: alert.reason === "sla" ? "Intercom SLA" : "Intercom",
            supportConnection: s.connectionId,
            supportCase: item.externalId,
            supportVersion: row.version,
          },
          latest: { reason: alert.reason === "sla" ? "warning" : "info" },
        },
      );
    }
    return true;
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
