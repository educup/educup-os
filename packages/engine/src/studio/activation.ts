import { type Database, desc, type Executor, eq, inArray } from "@agenteschat/db";
import { z } from "zod";
import { sha256 } from "../crypto";
import { ConflictError, ForbiddenError, NotFoundError } from "../errors";
import {
  type Access,
  type App,
  access,
  amount,
  apps,
  type Caller,
  checkRevision,
  event,
  type Job,
  jobs,
  need,
  nonce,
  policy,
  releases,
  type Scope,
  scoped,
  scopeOf,
  sessionOnly,
  sha,
  uuid,
  versions,
} from "./access";
import { lockBudget } from "./catalog";
import { releaseEvents } from "./events";
import { liveDeveloper } from "./identity";
import { compatibleHistory } from "./manifest";
import type { HostLimits } from "./providers";
import { fingerprint, snapshot } from "./source";
import { checkSpend } from "./usage";

export const publication = z
  .object({ appId: uuid, expected: uuid.nullable(), version: sha, target: uuid.optional(), key: nonce })
  .strict();
export type Publication = z.infer<typeof publication>;
export const localOnly = (app: App, limits: HostLimits = {}) =>
  app.backend !== "managed" &&
  (!app.source.repository || limits.internalOnly === true) &&
  !["public", "hybrid"].includes(app.audience);

export async function versionFor(db: Executor, s: Scope, hash: string) {
  const [v] = await db
    .select()
    .from(versions)
    .where(scoped(versions, s, eq(versions.sha, hash)));
  if (v?.checks.passed !== true || sha256(v.artifact) !== v.digest)
    throw new ConflictError("The prepared version is unavailable", "app_build_failed");
  return v;
}
export async function releaseFor(db: Executor, s: Scope, id: string | null) {
  if (!id) throw new NotFoundError("No active version");
  const [r] = await db
    .select()
    .from(releases)
    .where(scoped(releases, s, eq(releases.id, id), eq(releases.environment, "production")));
  if (!r) throw new NotFoundError();
  return r;
}
export async function active(db: Executor, app: App) {
  const release = await releaseFor(db, app, app.releaseId);
  return { release, version: await versionFor(db, app, release.sha) };
}

export async function publicationPlan(db: Database, a: Access, p: Publication, limits: HostLimits = {}) {
  const { app } = a;
  checkRevision(app.releaseId, p.expected);
  const version = await versionFor(db, app, p.version);
  const rules = await policy(db, app.orgId);
  const current = app.releaseId ? await active(db, app) : undefined;
  // A frontend rollback keeps the newest compatible schema. Keep that source revision across
  // repeated restores so the verified migration prefix cannot shrink with the frontend.
  const offline =
    !current && typeof app.source.withdrawnRelease === "string"
      ? await releaseFor(db, app, app.source.withdrawnRelease)
      : undefined;
  const reference = current?.release.receipt.schemaSource ?? offline?.receipt.schemaSource ?? offline?.sha;
  const schema =
    typeof reference === "string" && reference !== current?.version.sha
      ? await versionFor(db, app, reference)
      : current?.version;
  const previous = schema?.migrationHashes ?? {};
  if (p.target) {
    const target = await releaseFor(db, app, p.target);
    if (!current || target.id === app.releaseId || target.sha !== version.sha)
      throw new ConflictError("Select an earlier release");
    if (!compatibleHistory(version.migrationHashes, previous)) throw new ConflictError("Incompatible schema history");
  } else {
    checkRevision(app.head, p.version);
    if (version.checks.settings !== app.revision || version.checks.policy !== rules.revision)
      throw new ConflictError("Policy changed. Review a new version", "review_required");
    if (current && !compatibleHistory(previous, version.migrationHashes))
      throw new ConflictError("A forward database repair is required");
  }
  const additions = Object.keys(version.migrationHashes).filter((k) => !Object.hasOwn(previous, k));
  if (p.target && additions.length)
    throw new ConflictError("Verify database compatibility before restoring this version");
  const settings = {
    head: app.head,
    revision: app.revision,
    policy: rules.revision,
    ...(limits.internalOnly ? { internalOnly: true } : {}),
  };
  const external =
    !localOnly(app, limits) || Object.keys(version.migrationHashes).length > 0 || Object.keys(previous).length > 0;
  if (limits.internalOnly) {
    if (external || version.manifest.functions || current?.release.providerId)
      throw new ForbiddenError("This workspace only allows internal releases without hosted resources");
    // The checked artifact is served by the workspace. It must still come from a
    // reviewed GitHub merge, even though no hosted build or deployment is needed.
    if (app.source.repository && !(await snapshot(db, app, version.sha)).gitSha)
      throw new ConflictError("Publish a revision integrated with this repository first", "source_merge_required");
  }
  return {
    version: p.version,
    previous: p.expected,
    priorSchema: schema?.sha ?? null,
    restored: p.target ?? null,
    digest: version.digest,
    settings,
    external,
    additions,
    compatibilityRequired: external && !!p.target,
    environment: "production",
    automatic: !p.target && app.automatic && rules.automatic,
  };
}
export const jobSummary = (j: Job) => ({
  appId: j.appId,
  jobId: j.id,
  kind: j.kind,
  state: j.state,
  environment: j.environment,
  actorId: j.actorId,
  estimatedCents: j.estimatedCents,
  spentCents: j.spentCents,
  createdAt: j.createdAt.toISOString(),
  updatedAt: j.updatedAt.toISOString(),
  code: typeof j.result.code === "string" ? j.result.code : undefined,
  lastApplied: typeof j.result.lastApplied === "string" ? j.result.lastApplied : undefined,
  releaseId: typeof j.result.releaseId === "string" ? j.result.releaseId : undefined,
  version: typeof j.request.version === "string" ? j.request.version : undefined,
});

export async function findRetry(tx: Executor, a: Access, requestKey: string, hash: string) {
  const [old] = await tx
    .select()
    .from(jobs)
    .where(scoped(jobs, a.app, eq(jobs.actorId, a.actor.userId), eq(jobs.requestKey, requestKey)));
  if (old && old.fingerprint !== hash)
    throw new ConflictError("Request key already used with different inputs", "key_conflict");
  return old;
}

export async function requestPublication(
  db: Database,
  actor: Caller,
  input: Publication,
  estimate = 0,
  limits: HostLimits = {},
) {
  const p = publication.parse(input);
  return db.transaction(async (tx) => {
    const a = await access(tx, actor, p.appId, true);
    if (p.target) need(a, "publish");
    else if (!a.rights.has("edit") && !a.rights.has("publish")) throw new ForbiddenError();
    const hash = fingerprint({ kind: "release", p });
    const previous = await findRetry(tx, a, p.key, hash);
    if (previous) return jobSummary(previous);
    const plan = await publicationPlan(tx, a, p, limits);
    const [j] = await tx
      .insert(jobs)
      .values({
        ...scopeOf(a.app),
        actorId: actor.userId,
        kind: p.target ? "rollback" : "publish",
        estimatedCents: plan.external ? amount.parse(estimate) : 0,
        environment: "production",
        requestKey: p.key,
        fingerprint: hash,
        state: "approval",
        request: { ...plan, client: actor.principal?.id ?? null },
      })
      .returning();
    if (!j) throw new ConflictError("No publication job");
    await event(tx, actor, p.appId, "request_publication", { jobId: j.id, revision: p.version });
    return jobSummary(j);
  });
}

export async function releaseQueue(db: Database, actor: Caller, appId: string, offset = 0) {
  const a = await access(db, actor, appId);
  if (!a.rights.has("source") && !a.rights.has("publish")) throw new ForbiddenError();
  const view = await db
    .select()
    .from(jobs)
    .where(scoped(jobs, a.app, inArray(jobs.kind, ["publish", "rollback"])))
    .orderBy(desc(jobs.createdAt))
    .offset(offset)
    .limit(51);
  const log = await db
    .select()
    .from(releases)
    .where(scoped(releases, a.app))
    .orderBy(desc(releases.createdAt))
    .offset(offset)
    .limit(51);
  const candidates = await db
    .select({ sha: versions.sha, digest: versions.digest, actorId: versions.actorId, createdAt: versions.createdAt })
    .from(versions)
    .where(scoped(versions, a.app))
    .orderBy(desc(versions.createdAt))
    .offset(offset)
    .limit(51);
  return {
    active: a.app.releaseId,
    next: Math.max(view.length, log.length, candidates.length) > 50 ? offset + 50 : null,
    jobs: view.slice(0, 50).map((j) => ({
      ...jobSummary(j),
      approval: approvalOf(j),
      previous: j.request.previous,
      restored: j.request.restored,
      digest: j.request.digest,
      external: j.request.external,
      additions: j.request.additions,
    })),
    releases: log.slice(0, 50).map((r) => ({
      id: r.id,
      sha: r.sha,
      previous: r.previous,
      restored: r.restored,
      deployment: r.providerId,
      build: r.receipt.buildId,
      origin: r.receipt.origin,
      functions: r.receipt.functions,
      schemaRevision: r.receipt.schemaRevision,
      schemaSource: r.receipt.schemaSource,
      verified: r.receipt.verified,
      digest: r.receipt.digest,
      actorId: r.actorId,
      createdAt: r.createdAt.toISOString(),
    })),
    versions: candidates.slice(0, 50),
  };
}
export const approvalOf = (job: Job) =>
  fingerprint({
    id: job.id,
    kind: job.kind,
    estimatedCents: job.estimatedCents,
    fingerprint: job.fingerprint,
    actorId: job.actorId,
    request: job.request,
  });

export async function validateActivation(tx: Database, a: Access, job: Job, limits: HostLimits = {}) {
  const { app } = a;
  need(a, "publish");
  if (job.kind !== "publish" && job.kind !== "rollback") throw new NotFoundError();
  const p = publication.parse({
    appId: app.appId,
    version: job.request.version,
    expected: job.request.previous,
    target: job.request.restored ?? undefined,
    key: job.requestKey,
  });
  const plan = await publicationPlan(tx, a, p, limits);
  if (fingerprint({ ...plan, client: job.request.client }) !== fingerprint(job.request))
    throw new ConflictError("Release inputs changed", "review_required");
  const caller = await access(tx, { orgId: app.orgId, userId: job.actorId }, app.appId);
  if (!caller.rights.has("publish") && (p.target || !caller.rights.has("edit"))) throw new ForbiddenError();
  if (
    typeof job.request.client === "string" &&
    !(await liveDeveloper(tx, app.orgId, app.appId, job.actorId, job.request.client))
  )
    throw new ForbiddenError();
  return plan;
}

/** Call under the app lock, only after remote verification (if required). The installed artifact is
 * immutable. Activation never overwrites the code head, deletes business data or runs migrations locally. */
export async function activate(
  tx: Database,
  a: Access,
  job: Job,
  receipt?: {
    deployment: string;
    digest: string;
    verified: true;
    compatible: boolean;
    spentCents?: number;
    origin?: string;
    buildId?: string;
    schemaRevision?: string;
    functions?: import("./expressions").EdgeReceipt;
  },
  limits: HostLimits = {},
) {
  const { app, actor } = a;
  const plan = await validateActivation(tx, a, job, limits);
  if (
    plan.external &&
    (!receipt?.verified || !receipt.compatible || receipt.digest !== plan.digest || !receipt.deployment)
  )
    throw new ConflictError("The provider did not confirm this release", "deployment_unverified");
  const [r] = await tx
    .insert(releases)
    .values({
      ...scopeOf(app),
      sha: plan.version,
      previous: plan.previous,
      restored: plan.restored,
      actorId: actor.userId,
      environment: "production",
      providerId: receipt?.deployment,
      receipt: {
        digest: plan.digest,
        jobId: job.id,
        verified: !!receipt,
        compatible: true,
        buildId: receipt?.buildId,
        schemaSource: plan.restored ? plan.priorSchema : plan.version,
        functions: receipt?.functions,
        schemaRevision: receipt?.schemaRevision,
        origin: receipt?.origin,
      },
    })
    .returning();
  if (!r) throw new ConflictError("Could not activate the release");
  await tx.update(apps).set({ releaseId: r.id, updatedAt: new Date() }).where(scoped(apps, app));
  const [saved] = await tx
    .update(jobs)
    .set({
      state: "ready",
      result: { releaseId: r.id, origin: receipt?.origin },
      spentCents: receipt?.spentCents ?? job.estimatedCents,
      lease: null,
      leaseUntil: null,
      approvedBy: actor.userId,
      updatedAt: new Date(),
    })
    .where(scoped(jobs, app, eq(jobs.id, job.id)))
    .returning();
  if (!saved) throw new ConflictError("Could not save release receipt");
  await releaseEvents(tx, app, r.id, plan.version);
  await event(tx, actor, app.appId, job.kind, {
    jobId: job.id,
    releaseId: r.id,
    revision: plan.version,
    environment: "production",
  });
  return jobSummary(saved);
}

export async function decidePublication(
  db: Database,
  actor: Caller,
  appId: string,
  jobId: string,
  approval: string,
  approve: boolean,
  automatic = false,
  limits: HostLimits = {},
) {
  if (!automatic) sessionOnly(actor);
  return db.transaction(async (tx) => {
    await lockBudget(tx, actor.orgId);
    const a = await access(tx, actor, appId, true);
    need(a, "publish");
    const [job] = await tx
      .select()
      .from(jobs)
      .where(scoped(jobs, a.app, eq(jobs.id, jobId), inArray(jobs.kind, ["publish", "rollback"])))
      .for("update");
    if (!job) throw new NotFoundError();
    checkRevision(approvalOf(job), approval);
    if (job.state !== "approval") return jobSummary(job);
    if (approve) {
      const plan = await validateActivation(tx, a, job, limits);
      if (job.estimatedCents) {
        if (automatic) throw new ForbiddenError();
        await checkSpend(tx, a, job, limits);
      }
      if (automatic && (!plan.automatic || actor.principal || job.actorId !== actor.userId)) throw new ForbiddenError();
      if (!plan.external) return activate(tx, a, job, undefined, limits);
    }
    const [saved] = await tx
      .update(jobs)
      .set({
        state: approve ? "queued" : "cancelled",
        approvedBy: approve ? actor.userId : null,
        updatedAt: new Date(),
      })
      .where(scoped(jobs, a.app, eq(jobs.id, jobId)))
      .returning();
    if (!saved) throw new ConflictError("Missing publication request");
    await event(tx, actor, appId, approve ? "authorize_publication" : "cancel_publication", { jobId });
    return jobSummary(saved);
  });
}
/** Only a human publisher's acceptance may exercise the two opt-ins. Paid deployments
 * still get a separate, digest-bound spending decision. */
export async function publishAccepted(
  db: Database,
  actor: Caller,
  appId: string,
  version: string,
  estimate: number,
  limits: HostLimits = {},
) {
  if (actor.principal) return;
  const a = await access(db, actor, appId);
  if (
    !a.rights.has("publish") ||
    !a.app.automatic ||
    !(await policy(db, actor.orgId)).automatic ||
    a.app.head !== version
  )
    return;
  const p = { appId, expected: a.app.releaseId, version, key: "automatic-" + version };
  const summary = await requestPublication(db, actor, p, estimate, limits);
  if (estimate || summary.state !== "approval") return summary;
  const [job] = await db
    .select()
    .from(jobs)
    .where(scoped(jobs, a.app, eq(jobs.id, summary.jobId)));
  if (!job) throw new NotFoundError();
  return decidePublication(db, actor, appId, job.id, approvalOf(job), true, true, limits);
}

/** Never include environment values, arbitrary manifest fields or the release bundle. */
export async function serviceSummary(db: Database, actor: Caller, appId: string) {
  sessionOnly(actor);
  const a = await access(db, actor, appId);
  if (!a.rights.has("source") && !a.rights.has("configure")) throw new ForbiddenError();
  if (!a.app.releaseId) return { releaseId: null, backend: a.app.backend };
  const { version, release } = await active(db, a.app);
  const schema =
    typeof release.receipt.schemaSource === "string"
      ? await versionFor(db, a.app, release.receipt.schemaSource)
      : version;
  const m = version.manifest;
  return {
    releaseId: release.id,
    backend: a.app.backend,
    revision: version.sha,
    permissions: m.permissions ?? [],
    functions: m.functions ?? [],
    schedules: m.schedules ?? [],
    migrations: Object.keys(schema.migrationHashes ?? {}),
    environment: m.environment ?? [],
    schema: release.receipt.schemaRevision,
    verified: release.receipt.verified,
  };
}
