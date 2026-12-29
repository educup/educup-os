import { and, asc, type Database, desc, eq, gt, gte, schema, sql } from "@agenteschat/db";
import { z } from "zod";
import { assist, assistantFor, verifyDraft } from "./assistant";
import {
  type Installation,
  installation,
  missing,
  parse,
  type SupportDeps,
  scoped,
  settingsSchema,
  type Target,
  work,
} from "./policy";
import { committed } from "./projection";

const usage = schema.supportDraftUsage;
const monthly = 5_000_000_000;
const reservation = 25_000_000;
const target = z.strictObject({
  state: z.literal("queued"),
  revision: z.number().int(),
  version: z.number().int(),
});
const queued = target.extend({ inbound: z.number().int(), notBefore: z.number().int().optional() });
const reply = z.strictObject({
  inbound: z.number().int(),
  agentId: z.uuid(),
  text: z.string().min(1).max(25000),
});
// Keep inbound inside the paid answer. Even a worker from before revalidation
// cannot treat it as a fresh generation request during a rollback.
const check = target.extend({ candidate: reply.extend({ fingerprint: z.hash("sha256") }) });
const pending = z.union([queued, check]);
const ready = check.extend({ state: z.literal("ready") });
const legacy = target.extend({ state: z.literal("ready"), ...reply.shape });
const visible = z
  .union([ready, legacy])
  .transform((r) => ("candidate" in r ? { ...r.candidate, revision: r.revision } : r));

const utcDay = () => new Date().toISOString().slice(0, 10);

export async function draftBudget(db: Pick<Database, "select">, entry: Installation, day = utcDay()) {
  const { orgId } = entry;
  const daily = parse(settingsSchema, entry.settings).draftDailyLimit ?? 60;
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
async function reserve(db: Database, s: Target, revision: number) {
  const { orgId } = s;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"support-draft:" + orgId}))`);
    // Serialize a limit change with the reservation. All connections use the same workspace meter.
    const entry = await installation(tx, s, true);
    if (entry.revision !== revision) throw missing();
    const day = utcDay();
    if ((await draftBudget(tx, entry, day)).limited) return null;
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

export async function runSupportDraft(deps: SupportDeps, now = new Date()) {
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
      .where(
        and(
          eq(work.kind, "suggestion"),
          sql`${work.data}->>'state'='queued'`,
          gt(work.expiresAt, now),
          sql`coalesce(${work.data}->'notBefore','0'::jsonb) <= to_jsonb(${Math.floor(now.getTime() / 1000)}::bigint)`,
        ),
      )
      .orderBy(asc(work.createdAt))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!row) return null;
    const context = pending.safeParse(row.data);
    if (
      !context.success ||
      row.key !== String("candidate" in context.data ? context.data.candidate.inbound : context.data.inbound)
    ) {
      await tx
        .update(work)
        .set({ data: { state: "skipped" }, updatedAt: new Date() })
        .where(match(row));
      return null;
    }
    // The row lock protects the claim. A timestamp round trip through Date loses PostgreSQL
    // microseconds, and a later installation can reuse this message's key while the model runs.
    const claim = crypto.randomUUID();
    const { revision, version } = context.data;
    const [started] = await tx
      .update(work)
      .set({ data: { state: "started", claim, revision, version }, updatedAt: new Date() })
      .where(match(row))
      .returning({ key: work.key });
    return started ? { ...row, claim, context: context.data } : null;
  });
  if (!job) return false;
  const { orgId, connectionId, userId, externalId, context } = job;
  const s = { orgId, connectionId, userId, externalId, version: context.version };
  const claimed = and(
    match(job),
    sql`${work.data}->>'state'='started'`,
    sql`${work.data}->>'claim'=${job.claim}`,
    sql`${work.expiresAt}>now()`,
  );
  const version = sql<number>`(${work.data}->>'version')::int`;
  let day: string | null | undefined;
  const finish = (answer?: z.infer<typeof ready>) =>
    deps.db.transaction(async (tx) => {
      const [current] = await tx.select({ version }).from(work).where(claimed).for("update");
      if (!current) return false;
      // A projection can advance this exact message while the provider or model is in flight.
      // Only retry an unpaid read or recheck a completed answer. Never replay an uncertain charge.
      const changed = current.version !== context.version;
      const data =
        changed && (answer || day === undefined)
          ? { ...(answer ?? context), state: "queued", version: current.version }
          : (answer ?? { state: day === null ? "limit" : day ? "failed" : "skipped" });
      await tx.update(work).set({ data, updatedAt: new Date() }).where(claimed);
      return data.state === "ready";
    });
  const signal = AbortSignal.timeout(60_000);
  try {
    let output: z.infer<typeof ready>;
    if ("candidate" in context) {
      await verifyDraft(deps, s, { ...context.candidate, revision: context.revision }, signal);
      output = { ...context, state: "ready" };
    } else {
      const { revision, version: originalVersion, inbound } = context;
      let fingerprint: string | undefined;
      const answer = await assist(
        deps,
        s,
        { task: "draft", language: "Match the language of the latest customer message", shareContext: true },
        signal,
        {
          ...context,
          nanoUsd: reservation,
          reserve: async (digest) => {
            fingerprint = digest;
            day = await reserve(deps.db, s, revision);
            if (!day) throw missing();
          },
          currentVersion: async () => {
            const [current] = await deps.db.select({ version }).from(work).where(claimed);
            if (!current) throw missing();
            return current.version;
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
      output = parse(ready, {
        state: "ready",
        revision,
        version: originalVersion,
        candidate: { inbound, agentId: answer.agentId, text: answer.text, fingerprint },
      });
    }
    if (await finish(output)) await committed(deps, s, [], "support.work.changed");
  } catch {
    // Do not store connector errors, partial responses or customer content in failure records.
    await finish();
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
  const output = visible.safeParse(row.data);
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
