import { and, type Database, desc, eq, lt, or, schema, sql, type Transaction } from "@agenteschat/db";
import { getMembership } from "./organizations";

const { supportAccounts: a, supportOperators: o, supportConversations: c, supportReads: r, supportEvents: e } = schema;
export type SupportAccount = { orgId: string; connectionId: string };
type Operator = SupportAccount & { userId: string };
export type CaseSummary = { externalId: string; title: string; updatedAt: Date; state: string };
export type SupportPage = { items: CaseSummary[]; next: string | null };
const account = (s: SupportAccount) =>
  and(eq(a.orgId, s.orgId), eq(a.connectionId, s.connectionId), eq(a.enabled, true));
const access = (s: Operator) => and(eq(o.orgId, s.orgId), eq(o.connectionId, s.connectionId), eq(o.userId, s.userId));
async function save(tx: Transaction, s: SupportAccount, item: CaseSummary) {
  const { externalId, title, state, updatedAt } = item;
  if (!externalId || !state || !Number.isFinite(updatedAt.getTime())) throw new Error("Invalid support conversation");
  const rows = await tx
    .insert(c)
    .values({ orgId: s.orgId, connectionId: s.connectionId, externalId, title, state, updatedAt })
    .onConflictDoUpdate({
      target: [c.orgId, c.connectionId, c.externalId],
      set: { title, state, updatedAt, version: sql`${c.version}+1` },
      setWhere: lt(c.updatedAt, updatedAt),
    })
    .returning({ id: c.externalId });
  return rows.length > 0;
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
export async function applySupportEvent(db: Database, s: SupportAccount, eventId: string, item: CaseSummary) {
  if (!eventId) throw new Error("Missing event id");
  return db.transaction(async (tx) => {
    const [active] = await tx.select().from(a).where(account(s)).for("share");
    if (!active) return false;
    const receipt = await tx
      .insert(e)
      .values({ orgId: s.orgId, connectionId: s.connectionId, eventId })
      .onConflictDoNothing()
      .returning();
    if (!receipt.length) return false;
    return save(tx, s, item);
  });
}

export async function supportQueue(db: Database, s: Operator, before?: Pick<CaseSummary, "updatedAt" | "externalId">) {
  if (!(await getMembership(db, s.userId, s.orgId, { fresh: true }))) return [];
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
    if (!(await getMembership(tx, s.userId, s.orgId, { fresh: true }))) return false;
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
