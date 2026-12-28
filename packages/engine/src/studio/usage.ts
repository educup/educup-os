import { and, type Database, type Executor, eq, ne, sql } from "@agenteschat/db";
import { z } from "zod";
import { ConflictError, NotFoundError } from "../errors";
import {
  type Access,
  type App,
  access,
  type Caller,
  checkRevision,
  event,
  type Job,
  jobs,
  need,
  policy,
  scoped,
  sessionOnly,
  sha,
  uuid,
} from "./access";
import { lockBudget } from "./catalog";
import type { HostLimits } from "./providers";
import { fingerprint } from "./source";

const periodStart = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
};
export async function totals(db: Executor, app: App, skip?: string, limits: HostLimits = {}) {
  const cutoff = periodStart();
  // An uncertain or running operation reserves its full amount, even across billing periods.
  // A recurring managed project remains reserved until a confirmed deprovisioning.
  const amount = sql`case
  when ${jobs.state} in ('working','queued','unknown') then ${jobs.estimatedCents}
  when ${jobs.kind}='provision_backend' and ${jobs.state}='ready' then coalesce(${jobs.spentCents},${jobs.estimatedCents})
  when ${jobs.updatedAt} >= ${cutoff} then coalesce(${jobs.spentCents},0)
  else 0 end`;
  const [subtotal] = await db
    .select({
      all: sql<number>`coalesce(sum(${amount}),0)`.mapWith(Number),
      project: sql<number>`coalesce(sum(${amount}) filter (where ${jobs.appId}=${app.appId}),0)`.mapWith(Number),
      reserved:
        sql<number>`coalesce(sum(${jobs.estimatedCents}) filter (where ${jobs.appId}=${app.appId} and ${jobs.state} in ('queued','working','unknown')),0)`.mapWith(
          Number,
        ),
    })
    .from(jobs)
    .where(and(eq(jobs.orgId, app.orgId), skip ? ne(jobs.id, skip) : undefined));
  const rules = await policy(db, app.orgId);
  return {
    month: cutoff.toISOString(),
    workspace: subtotal?.all ?? 0,
    app: subtotal?.project ?? 0,
    reserved: subtotal?.reserved ?? 0,
    workspaceCap: Math.min(rules.budgetCents, limits.monthlyLimitCents ?? Infinity),
    appCap: app.budgetCents,
  };
}

export async function checkSpend(db: Database, a: Access, job: Job, limits: HostLimits = {}) {
  if (job.estimatedCents === 0) return;
  need(a, "spend");
  const t = await totals(db, a.app, job.id, limits);
  if (t.workspace + job.estimatedCents > t.workspaceCap || t.app + job.estimatedCents > t.appCap)
    throw new ConflictError("This request exceeds the app or workspace budget", "app_budget");
}
export async function usage(db: Database, actor: Caller, appId: string, limits: HostLimits = {}) {
  const a = await access(db, actor, appId);
  need(a, "spend");
  const t = await totals(db, a.app, undefined, limits);
  const alert = (n: number, cap: number) =>
    cap === 0 ? "disabled" : n >= cap ? "limit" : n >= cap * 0.8 ? "near_limit" : "ok";
  const items = await db
    .select({
      kind: jobs.kind,
      environment: jobs.environment,
      state: jobs.state,
      spent: sql<number>`coalesce(sum(${jobs.spentCents}),0)`.mapWith(Number),
      reserved: sql<number>`coalesce(sum(${jobs.estimatedCents}),0)`.mapWith(Number),
      count: sql<number>`count(*)`.mapWith(Number),
    })
    .from(jobs)
    .where(
      scoped(
        jobs,
        a.app,
        sql`(${jobs.updatedAt}>=${periodStart()} or ${jobs.state} in ('unknown','queued','working') or (${jobs.kind}='provision_backend' and ${jobs.state}='ready'))`,
      ),
    )
    .groupBy(jobs.kind, jobs.environment, jobs.state);
  return {
    currency: "USD",
    ...t,
    appAlert: alert(t.app, t.appCap),
    workspaceAlert: alert(t.workspace, t.workspaceCap),
    items: items.map((item) => ({
      ...item,
      reserved: ["unknown", "queued", "working"].includes(item.state) ? item.reserved : 0,
    })),
  };
}
export const spendDecision = z.object({ appId: uuid, jobId: uuid, approval: sha, approve: z.boolean() }).strict();
export const estimateDigest = (j: Job) =>
  fingerprint({
    id: j.id,
    appId: j.appId,
    actor: j.actorId,
    kind: j.kind,
    environment: j.environment,
    estimatedCents: j.estimatedCents,
    request: j.request,
  });
export async function authorizeSpend(
  db: Database,
  actor: Caller,
  input: z.infer<typeof spendDecision>,
  limits: HostLimits = {},
) {
  sessionOnly(actor);
  const { appId, jobId, approval, approve } = spendDecision.parse(input);
  return db.transaction(async (tx) => {
    await lockBudget(tx, actor.orgId);
    const a = await access(tx, actor, appId, true);
    need(a, "spend");
    const [j] = await tx
      .select()
      .from(jobs)
      .where(scoped(jobs, a.app, eq(jobs.id, jobId)))
      .for("update");
    if (!j || ["publish", "rollback"].includes(j.kind)) throw new NotFoundError();
    checkRevision(estimateDigest(j), approval);
    if (j.state !== "approval") return { state: j.state, jobId };
    if (approve) {
      checkRevision(j.request.revision as number, a.app.revision);
      await checkSpend(tx, a, j, limits);
    }
    const state = approve ? "queued" : "cancelled";
    await tx
      .update(jobs)
      .set({ state, approvedBy: approve ? actor.userId : null, updatedAt: new Date() })
      .where(scoped(jobs, a.app, eq(jobs.id, j.id)));
    await event(tx, actor, appId, approve ? "authorize_spend" : "decline_spend", { jobId, environment: j.environment });
    return { state, jobId };
  });
}
