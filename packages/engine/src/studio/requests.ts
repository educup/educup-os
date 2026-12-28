import { type Database, desc, eq, inArray, sql } from "@agenteschat/db";
import { z } from "zod";
import { ConflictError, ForbiddenError, NotFoundError } from "../errors";
import {
  type Access,
  access,
  amount,
  type Caller,
  checkRevision,
  draftRunning,
  drafts,
  event,
  type Job,
  jobs,
  need,
  nonce,
  policy,
  scoped,
  scopeOf,
  sha,
  uuid,
  version,
} from "./access";
import { findRetry, jobSummary } from "./activation";
import { lockBudget } from "./catalog";
import { update } from "./drafts";
import { liveDeveloper } from "./identity";
import type { Providers } from "./providers";
import { decision, inspectCandidate, requireCurrentAuthor, validateReview } from "./review";
import { draftFor, filePath, fingerprint, seeDraft } from "./source";
import { estimateDigest } from "./usage";

const bound = update.extend({ key: nonce });
const resource = z.object({ appId: uuid, key: nonce, expected: version }).strict();
export const runRequest = bound.extend({
  kind: z.literal("command"),
  argv: z
    .array(
      z
        .string()
        .max(2048)
        .refine((s) => !s.includes("\0")),
    )
    .min(1)
    .max(48),
  directory: filePath.optional(),
  seconds: z.number().int().min(1).max(120),
});
export const checksRequest = bound.extend({ kind: z.literal("checks") });
export const mergeRequest = decision.extend({ kind: z.literal("integrate"), key: nonce });
export const previewRequest = bound.extend({ kind: z.enum(["open", "suspend"]), warm: uuid.optional() });
export const dataRequest = resource.extend({
  kind: z.literal("provision_backend"),
  region: z.string().regex(/^[a-z][a-z0-9-]{1,35}$/),
});
export const workRequest = z.discriminatedUnion("kind", [
  runRequest,
  checksRequest,
  mergeRequest,
  previewRequest,
  dataRequest,
]);
export type WorkRequest = z.infer<typeof workRequest>;
export const workPage = z
  .object({
    appId: uuid,
    jobId: uuid.optional(),
    filter: z
      .string()
      .regex(/^[a-fA-F0-9-]{1,64}$/)
      .optional(),
    draftId: uuid.optional(),
    environment: z.enum(["production", "source", "draft"]).optional(),
    offset: version.default(0),
  })
  .strict();
export const retryRequest = z.object({ appId: uuid, id: uuid, expected: sha }).strict();
export const scheduleRates = (profiles: Providers, kind: string, warm?: unknown) => {
  // The gateway must reject a missing or expired generation without starting a container.
  if (
    kind === "open" &&
    profiles.sandbox?.refreshWithinLease &&
    typeof warm === "string" &&
    uuid.safeParse(warm).success
  )
    return 0;
  const r = profiles.rates;
  switch (kind) {
    case "checks":
      return amount.parse(r.build);
    case "command":
    case "open":
      return amount.parse(r.sandbox);
    case "publish":
    case "rollback":
      return amount.parse(r.deploy);
    case "provision_backend":
      return amount.parse(r.backend);
    case "connect_domain":
      return amount.parse(r.domain);
    default:
      return 0;
  }
};

export async function candidateInput(
  db: Database,
  a: Access,
  p: z.infer<typeof mergeRequest> | z.infer<typeof checksRequest>,
) {
  const d = await draftFor(db, a, p.draftId);
  checkRevision(d.head, p.expected);
  need(a, "source");
  const own = d.ownerId === a.actor.userId && a.rights.has("edit") && seeDraft(a, d, true);
  if (!own && !a.rights.has("review")) throw new ForbiddenError();
  if (d.state !== "submitted") throw new ConflictError("Submit this draft first");
  await requireCurrentAuthor(db, a, d);
  const audit = await inspectCandidate(db, a, d);
  if (audit.status === "conflict")
    throw new ConflictError("Merge conflict", "draft_conflict", { paths: audit.result.conflicts });
  if (p.kind === "integrate") {
    if (!a.app.source.repository || audit.status !== "ready") throw new ConflictError("Pass checks before merging");
    checkRevision(a.app.head, p.main);
    checkRevision(audit.details.digest, p.digest);
    await validateReview(db, a, d, p.digest, audit.details.independentReview);
  }
  return { d, audit };
}
export async function submission(db: Database, a: Access, p: WorkRequest) {
  const rules = await policy(db, a.app.orgId);
  const { key: _key, kind: _kind, ...payload } = p;
  const params = {
    ...payload,
    revision: a.app.revision,
    policy: rules.revision,
    client: a.actor.principal?.id ?? null,
  };
  if (p.kind === "provision_backend") {
    if (!a.rights.has("edit") && !a.rights.has("configure")) throw new ForbiddenError();
    checkRevision(a.app.revision, p.expected);
    if (a.app.backend !== "managed" || (rules.region !== "auto" && rules.region !== p.region))
      throw new ForbiddenError("Select a permitted managed region");
    return { ...params, region: p.region };
  }
  if (p.kind === "checks" || p.kind === "integrate") {
    const { audit } = await candidateInput(db, a, p);
    return { ...params, candidate: audit.details.candidate, base: audit.result.base.sha, main: a.app.head };
  }
  const d = await draftFor(db, a, p.draftId, true);
  checkRevision(d.head, p.expected);
  if (
    "warm" in p &&
    p.warm &&
    (p.kind !== "open" ||
      p.warm !== d.runtime.generation ||
      d.runtime.live !== true ||
      typeof d.runtime.expiresAt !== "string" ||
      !(Date.parse(d.runtime.expiresAt) > Date.now()))
  )
    throw new ConflictError("Preview changed");
  if (p.kind !== "suspend" && !draftRunning(d)) throw new ConflictError("Resume this draft before running code");
  if (p.kind === "command" && (!p.argv[0]?.trim() || p.argv.join(" ").length > 8192))
    throw new ConflictError("Shorten the command");
  return { ...params };
}
export async function requestWork(db: Database, actor: Caller, profiles: Providers, input: WorkRequest) {
  const p = workRequest.parse(input);
  const { kind, appId, key } = p;
  const estimatedCents = scheduleRates(profiles, kind, "warm" in p ? p.warm : undefined);
  const hash = fingerprint({ kind, p });
  return db.transaction(async (tx) => {
    const a = await access(tx, actor, appId, true);
    const old = await findRetry(tx, a, key, hash);
    if (old) return jobSummary(old);
    const request = await submission(tx, a, p);
    if (kind === "provision_backend") {
      const [exists] = await tx
        .select()
        .from(jobs)
        .where(
          scoped(
            jobs,
            a.app,
            eq(jobs.kind, kind),
            inArray(jobs.state, ["ready", "approval", "working", "unknown", "queued", "blocked"]),
          ),
        )
        .limit(1);
      if (exists) {
        if (exists.request.region !== p.region) throw new ConflictError("A project already exists in another region");
        return jobSummary(exists);
      }
    }
    if (kind === "integrate" || kind === "checks") {
      const [prior] = await tx
        .select()
        .from(jobs)
        .where(
          scoped(
            jobs,
            a.app,
            eq(jobs.kind, kind),
            sql`${jobs.request}->>'candidate'=${(request as { candidate: string }).candidate}`,
            inArray(jobs.state, ["ready", "approval", "queued", "unknown", "working"]),
          ),
        )
        .limit(1);
      if (prior) return jobSummary(prior);
    }
    const [backlog] = await tx
      .select({ count: sql<number>`count(*)::integer` })
      .from(jobs)
      .where(
        scoped(
          jobs,
          a.app,
          eq(jobs.actorId, actor.userId),
          inArray(jobs.state, ["queued", "approval", "working", "unknown"]),
        ),
      );
    if ((backlog?.count ?? 0) >= 40) throw new ConflictError("Wait for the current work to finish");
    const [saved] = await tx
      .insert(jobs)
      .values({
        ...scopeOf(a.app),
        actorId: actor.userId,
        kind,
        environment: kind === "provision_backend" ? "production" : "draft",
        requestKey: key,
        fingerprint: hash,
        request,
        estimatedCents,
        state: estimatedCents || kind === "provision_backend" ? "approval" : "queued",
      })
      .returning();
    if (!saved) throw new ConflictError("Could not schedule the request");
    await event(tx, actor, appId, "schedule_" + kind, {
      jobId: saved.id,
      environment: saved.environment,
      ...("draftId" in p ? { draftId: p.draftId } : {}),
    });
    return jobSummary(saved);
  });
}
export function requestOf(j: Job) {
  const {
    client: _client,
    policy: _policy,
    revision: _revision,
    base: _base,
    candidate: _candidate,
    main,
    ...data
  } = j.request;
  return workRequest.parse({ ...data, kind: j.kind, key: j.requestKey, ...(j.kind === "integrate" ? { main } : {}) });
}
export async function verifySubmission(db: Database, a: Access, j: Job) {
  const client = j.request.client;
  if (typeof client === "string" && !(await liveDeveloper(db, j.orgId, j.appId, j.actorId, client)))
    throw new ForbiddenError();
  const p = requestOf(j);
  const request = await submission(db, a, p);
  checkRevision(fingerprint({ ...request, client }), fingerprint(j.request));
  return p;
}
export const retryDigest = (j: Job) =>
  fingerprint({
    id: j.id,
    state: j.state,
    attempts: j.attempts,
    updated: j.updatedAt.toISOString(),
    request: j.fingerprint,
  });
export async function listWork(db: Database, actor: Caller, input: z.infer<typeof workPage>) {
  const { appId, jobId, draftId, offset, environment, filter } = workPage.parse(input);
  const a = await access(db, actor, appId);
  if (!["source", "configure", "publish", "spend", "domains"].some((r) => a.rights.has(r as "source")))
    throw new ForbiddenError();
  if (draftId) await draftFor(db, a, draftId);
  // Apply visibility before pagination. A workspace spender may see charges for private work, but
  // private revision prefixes must neither match the search nor appear in those billing rows.
  const pay = a.rights.has("spend") && !actor.principal;
  const accessible = new Set(
    draftId
      ? [draftId]
      : a.rights.has("source")
        ? (await db.select().from(drafts).where(scoped(drafts, a.app))).filter((d) => seeDraft(a, d)).map((d) => d.id)
        : [],
  );
  const general = ["source", "configure", "publish", "domains"].some((r) => a.rights.has(r as "source"));
  const draftRef = sql`${jobs.request}->>'draftId'`;
  const visibleRow = sql`((${draftRef} is null and ${general}) or ${inArray(draftRef, [...accessible])})`;
  const prefix = filter?.toLowerCase();
  const matches = prefix
    ? sql`(starts_with(${jobs.id}::text, ${prefix}) or starts_with(${jobs.request}->>'version', ${prefix}) or starts_with(${jobs.result}->>'releaseId', ${prefix}) or (${visibleRow} and starts_with(coalesce(${jobs.request}->>'expected',${jobs.request}->>'head'), ${prefix})))`
    : undefined;
  const list = await db
    .select()
    .from(jobs)
    .where(
      scoped(
        jobs,
        a.app,
        sql`${jobs.kind} <> 'receipt'`,
        pay ? undefined : visibleRow,
        matches,
        jobId ? eq(jobs.id, jobId) : undefined,
        environment ? eq(jobs.environment, environment) : undefined,
        draftId ? sql`${jobs.request}->>'draftId'=${draftId}` : undefined,
      ),
    )
    .orderBy(desc(jobs.createdAt), desc(jobs.id))
    .offset(offset)
    .limit(26);
  const items = [];
  for (const j of list.slice(0, 25)) {
    const supportsSpend = pay && j.state === "approval" && !["publish", "rollback"].includes(j.kind);
    const ref = typeof j.request.draftId === "string" ? j.request.draftId : undefined;
    const visible = ref ? accessible.has(ref) : general;
    if (!pay && !visible) continue;
    const user = j.actorId === actor.userId && (!actor.principal || actor.principal.id === j.request.client);
    const retryable =
      j.kind !== "model" &&
      ["blocked", "failed", "unknown"].includes(j.state) &&
      user &&
      !(j.kind === "command" && j.state === "unknown");
    const note =
      visible && (j.kind !== "command" || user) && typeof j.result.outputText === "string"
        ? j.result.outputText
        : undefined;
    items.push({
      ...jobSummary(j),
      draftId: visible ? ref : undefined,
      estimate: supportsSpend ? estimateDigest(j) : undefined,
      region: j.request.region,
      retry: retryable ? retryDigest(j) : undefined,
      ...(visible
        ? {
            pull: j.result.pull,
            link: j.result.link,
            revision: j.request.expected ?? j.request.head,
            exitCode: j.result.exitCode,
            expiresAt: j.result.expiresAt,
            output: note,
          }
        : {}),
    });
  }
  if (jobId && !items.length) throw new NotFoundError();
  return { items, next: list.length > 25 ? offset + 25 : null };
}
export async function retryWork(db: Database, actor: Caller, profiles: Providers, input: z.infer<typeof retryRequest>) {
  const { appId, id, expected } = retryRequest.parse(input);
  return db.transaction(async (tx) => {
    await lockBudget(tx, actor.orgId);
    const a = await access(tx, actor, appId, true);
    const [j] = await tx
      .select()
      .from(jobs)
      .where(scoped(jobs, a.app, eq(jobs.id, id)))
      .for("update");
    if (
      !j ||
      j.kind === "model" ||
      j.kind === "receipt" ||
      j.actorId !== actor.userId ||
      (actor.principal && actor.principal.id !== j.request.client)
    )
      throw new NotFoundError();
    checkRevision(retryDigest(j), expected);
    if (!["blocked", "failed", "unknown"].includes(j.state)) return jobSummary(j);
    if (j.kind === "command" && j.state === "unknown")
      throw new ConflictError("Check the terminal result first. This command will not be repeated.");
    const cost = scheduleRates(profiles, j.kind, j.request.warm);
    if (j.state === "unknown" && cost !== j.estimatedCents)
      throw new ConflictError("Reconcile the original estimate first");
    const needsHuman =
      j.state !== "unknown" && (cost > 0 || ["publish", "rollback", "provision_backend"].includes(j.kind));
    const [saved] = await tx
      .update(jobs)
      .set({
        state: needsHuman ? "approval" : "queued",
        estimatedCents: cost,
        approvedBy: needsHuman ? null : j.approvedBy,
        lease: null,
        leaseUntil: null,
        updatedAt: new Date(),
      })
      .where(scoped(jobs, a.app, eq(jobs.id, id)))
      .returning();
    if (!saved) throw new ConflictError("Request was not found");
    await event(tx, actor, appId, "retry_" + j.kind, { jobId: id });
    return jobSummary(saved);
  });
}
