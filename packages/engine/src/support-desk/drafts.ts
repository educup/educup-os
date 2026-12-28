import { and, asc, type Database, desc, eq, gt, gte, schema, sql } from "@agenteschat/db";
import { z } from "zod";
import { assist, assistantFor } from "./assistant";
import { missing, parse, type SupportDeps, scoped, type Target, work } from "./policy";
import { committed } from "./projection";

const usage = schema.supportDraftUsage;
const monthly = 5_000_000_000;
const daily = 60;
const reservation = 25_000_000;
const queued = z.object({ revision: z.number().int(), version: z.number().int(), inbound: z.number().int() });
const ready = queued.extend({ state: z.literal("ready"), agentId: z.uuid(), text: z.string().min(1).max(25000) });

const utcDay = () => new Date().toISOString().slice(0, 10);

export async function draftBudget(db: Pick<Database, "select">, orgId: string, day = utcDay()) {
  const [totals] = await db
    .select({
      spent: sql<string>`coalesce(sum(${usage.nanoUsd}),0)`,
      today: sql<number>`coalesce(sum(${usage.calls}) filter(where ${usage.day}=${day}),0)::int`,
    })
    .from(usage)
    .where(and(eq(usage.orgId, orgId), gte(usage.day, day.slice(0, 7) + "-01")));
  const spent = Number(totals?.spent ?? 0),
    today = totals?.today ?? 0;
  const limited = spent + reservation > monthly || today >= daily;
  return {
    spentCents: Math.ceil(spent / 10000000),
    monthlyCents: monthly / 10000000,
    today,
    daily,
    limited,
    warning: limited || spent >= monthly * 0.8 || today >= daily * 0.8,
  };
}

// All installations share one pool. Leave the reservation charged after a timeout
// or process crash: the model provider may have accepted the request.
async function reserve(db: Database, orgId: string) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"support-draft:" + orgId}))`);
    const day = utcDay();
    if ((await draftBudget(tx, orgId, day)).limited) return null;
    await tx
      .insert(usage)
      .values({ orgId, day, calls: 1, nanoUsd: reservation })
      .onConflictDoUpdate({
        target: [usage.orgId, usage.day],
        set: { calls: sql`${usage.calls}+1`, nanoUsd: sql`${usage.nanoUsd}+${reservation}` },
      });
    return day;
  });
}

export async function runSupportDraft(deps: SupportDeps) {
  if (!deps.gateway) return false;
  const match = (w: typeof work.$inferSelect) =>
    and(
      scoped(work, w),
      eq(work.userId, w.userId),
      eq(work.externalId, w.externalId),
      eq(work.kind, "suggestion"),
      eq(work.key, w.key),
    );
  const job = await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(work)
      .where(and(eq(work.kind, "suggestion"), sql`${work.data}->>'state'='queued'`, gt(work.expiresAt, new Date())))
      .orderBy(asc(work.createdAt))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!row) return null;
    // The row lock protects the claim. A timestamp round trip through Date loses PostgreSQL
    // microseconds, and a later installation can reuse this message's key while the model runs.
    const claim = crypto.randomUUID();
    const [started] = await tx
      .update(work)
      .set({ data: { state: "started", claim }, updatedAt: new Date() })
      .where(match(row))
      .returning({ key: work.key });
    return started ? { ...row, claim } : null;
  });
  if (!job) return false;
  const { orgId, connectionId, userId, externalId } = job;
  let day: string | null | undefined;
  const finish = async (data: unknown) =>
    deps.db
      .update(work)
      .set({ data, updatedAt: new Date() })
      .where(
        and(
          match(job),
          sql`${work.data}->>'state'='started'`,
          sql`${work.data}->>'claim'=${job.claim}`,
          gt(work.expiresAt, new Date()),
        ),
      )
      .returning({ key: work.key });
  try {
    const context = parse(queued, job.data);
    const s = { orgId, connectionId, userId, externalId, version: context.version };
    const answer = await assist(
      deps,
      s,
      { task: "draft", language: "Match the language of the latest customer message", shareContext: true },
      AbortSignal.timeout(60_000),
      {
        ...context,
        nanoUsd: reservation,
        reserve: async () => {
          day = await reserve(deps.db, orgId);
          if (!day) throw missing();
        },
        settle: async (cost) => {
          if (!day || !Number.isSafeInteger(cost) || cost < 0) return;
          await deps.db
            .update(usage)
            .set({ nanoUsd: sql`${usage.nanoUsd}-${reservation}+${cost}` })
            .where(and(eq(usage.orgId, orgId), eq(usage.day, day)));
        },
      },
    );
    const data = parse(ready, { ...context, state: "ready", agentId: answer.agentId, text: answer.text });
    const [saved] = await finish(data);
    if (saved) await committed(deps, s, [], "support.work.changed");
  } catch {
    // Do not store connector errors, partial responses or customer content in failure records.
    await finish({ state: day === null ? "limit" : day ? "failed" : "skipped" });
  }
  return true;
}

export async function suggestionFor(deps: SupportDeps, s: Target, owner: string) {
  const [row] = await deps.db
    .select({ data: work.data, at: work.updatedAt })
    .from(work)
    .where(
      and(
        scoped(work, s),
        eq(work.externalId, s.externalId),
        eq(work.userId, owner),
        eq(work.kind, "suggestion"),
        gt(work.expiresAt, new Date()),
        sql`${work.data}->>'state'='ready' and ${work.data}->>'version'=${String(s.version)}`,
      ),
    )
    .orderBy(desc(work.updatedAt))
    .limit(1);
  if (!row) return null;
  const output = ready.safeParse(row.data);
  if (!output.success) return null;
  const agent = await assistantFor(deps, s).catch(() => null);
  if (
    !agent ||
    agent.id !== output.data.agentId ||
    agent.revision !== output.data.revision ||
    agent.autoDraftFor !== owner
  )
    return null;
  return { name: agent.name, text: output.data.text, at: row.at };
}
