import { randomUUID } from "node:crypto";
import { and, asc, type Database, desc, eq, gt, inArray, isNull, lte, or, sql } from "@agenteschat/db";
import { ZodError, z } from "zod";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { redactCredentials } from "../tool-detail";
import {
  type Access,
  access,
  amount,
  apps,
  type Caller,
  checkRevision,
  domains,
  draftRunning,
  drafts,
  event,
  type Files,
  type Job,
  jobs,
  need,
  policy,
  type Scope,
  scoped,
  scopeOf,
  uuid,
} from "./access";
import {
  activate,
  active,
  jobSummary,
  publishAccepted,
  releaseFor,
  validateActivation,
  versionFor,
} from "./activation";
import { lockBudget } from "./catalog";
import { invalidatePreview } from "./drafts";
import { edgeReceipt } from "./expressions";
import { sourceRef } from "./github";
import { liveDeveloper } from "./identity";
import { migrationsOf, planMigrations, prepare, readManifest } from "./manifest";
import { checkProvider, invalid, missingProvider, ProviderFailure, type Providers, type Recheck } from "./providers";
import { candidateInput, requestOf, scheduleRates, verifySubmission } from "./requests";
import { acceptDraft } from "./review";
import { checkedDomain, domainReceipt } from "./settings";
import { draftFor, fingerprint, limits, snapshot } from "./source";
import { checkSpend } from "./usage";

const seconds = 1000;
const lifetime = 12 * 60 * seconds;
const domainJobs = ["connect_domain", "verify_domain", "detach_domain"];
const releaseJobs = ["publish", "rollback"];
const serialized = ["integrate", "provision_repository", ...releaseJobs];
const runnerKinds = [...serialized, ...domainJobs, "provision_backend", "checks", "command", "open", "suspend"];
const subject = (j: Job, userId = j.actorId): Caller => ({ orgId: j.orgId, userId });
const sameJob = (job: Job) => scoped(jobs, job, eq(jobs.id, job.id));
const activeLease = (j: Job) =>
  and(sameJob(j), eq(jobs.state, "working"), eq(jobs.lease, j.lease ?? randomUUID()), gt(jobs.leaseUntil, new Date()));
const safeText = (output: string) =>
  redactCredentials(output.slice(0, limits.log * 2))
    .replace(/\b(?:st[bds]|sl[aspv]|aso[arc])_[a-zA-Z0-9_-]+/g, "[redacted]")
    .replace(/\p{Cc}/gu, (c) => (c === "\n" || c === "\t" ? c : ""))
    .slice(0, limits.log);
const cleanId = z
  .string()
  .min(1)
  .max(192)
  .regex(/^[A-Za-z0-9:._/-]+$/);
type Progress = { data: Record<string, unknown>; spentCents?: number; providerId?: string; pending?: boolean };
const expired = (j: Job) => j.leaseUntil && j.leaseUntil <= new Date();

export async function claimStudioJob(db: Database, scope?: Scope) {
  return db.transaction(async (tx) => {
    const now = new Date();
    const list = await tx
      .select()
      .from(jobs)
      .where(
        and(
          scope ? scoped(jobs, scope) : undefined,
          inArray(jobs.kind, runnerKinds),
          or(
            and(eq(jobs.state, "queued"), or(isNull(jobs.leaseUntil), lte(jobs.leaseUntil, now))),
            and(eq(jobs.state, "working"), lte(jobs.leaseUntil, now)),
          ),
        ),
      )
      .orderBy(asc(jobs.updatedAt), asc(jobs.id))
      .limit(8)
      .for("update", { skipLocked: true });
    for (const j of list) {
      if (j.state === "working" && expired(j) && j.kind === "command") {
        await tx
          .update(jobs)
          .set({
            state: "unknown",
            lease: null,
            leaseUntil: null,
            result: { code: "command_interrupted" },
            updatedAt: now,
          })
          .where(sameJob(j));
        continue;
      }
      if (serialized.includes(j.kind)) {
        const [lock] = await tx
          .select({ held: sql<boolean>`pg_try_advisory_xact_lock(hashtext(${"studio-release:" + j.appId}))` })
          .from(apps)
          .where(scoped(apps, j));
        if (!lock?.held) continue;
        const [busy] = await tx
          .select({ id: jobs.id })
          .from(jobs)
          .where(scoped(jobs, j, inArray(jobs.kind, serialized), eq(jobs.state, "working"), gt(jobs.leaseUntil, now)))
          .limit(1);
        if (busy) continue;
      }
      const [updated] = await tx
        .update(jobs)
        .set({
          state: "working",
          lease: randomUUID(),
          leaseUntil: new Date(now.getTime() + lifetime),
          attempts: j.attempts + 1,
          updatedAt: now,
        })
        .where(sameJob(j))
        .returning();
      return updated;
    }
    return;
  });
}
async function verifyStudioJob(db: Database, j: Job, profiles: Providers, write = false) {
  if (write) await lockBudget(db, j.orgId);
  const a = await access(db, subject(j), j.appId, write);
  const [job] = await db.select({ id: jobs.id }).from(jobs).where(activeLease(j));
  if (!job) throw new ConflictError("The job is no longer leased");
  if (scheduleRates(profiles, j.kind, j.request.warm) !== j.estimatedCents)
    throw new ProviderFailure("refused", "estimate_changed");
  if (j.estimatedCents || j.kind === "provision_backend") {
    if (!j.approvedBy) throw new ForbiddenError();
    const authority = await access(db, subject(j, j.approvedBy), j.appId);
    need(authority, "spend");
    await checkSpend(db, authority, j, profiles);
  }
  if (j.kind === "provision_repository") {
    need(a, "edit");
    const rules = await policy(db, j.orgId);
    if (
      !rules.repositoryOwner ||
      !rules.installationId ||
      rules.repositoryOwner !== j.request.owner ||
      rules.installationId !== j.request.installationId ||
      j.request.head !== a.app.head ||
      a.app.source.repository ||
      a.app.source.kind !== "managed"
    )
      throw new ConflictError("Repository settings changed");
    if (
      typeof j.request.client === "string" &&
      !(await liveDeveloper(db, j.orgId, j.appId, j.actorId, j.request.client))
    )
      throw new ForbiddenError();
  } else if (releaseJobs.includes(j.kind)) {
    if (!j.approvedBy) throw new ForbiddenError();
    const approver = await access(db, subject(j, j.approvedBy), j.appId);
    await validateActivation(db, approver, j, profiles);
    return approver;
  } else if (domainJobs.includes(j.kind)) {
    await checkedDomain(db, a, j);
    checkRevision(a.app.revision, j.request.revision as number);
  } else {
    await verifySubmission(db, a, j);
  }
  return a;
}

export async function managedBackend(db: Database, s: Scope) {
  const [record] = await db
    .select({ project: jobs.providerId, region: jobs.request })
    .from(jobs)
    .where(scoped(jobs, s, eq(jobs.kind, "provision_backend"), eq(jobs.state, "ready")))
    .orderBy(desc(jobs.updatedAt))
    .limit(1);
  if (!record?.project) throw missingProvider("backend");
  return record.project;
}
async function deployStudioJob(
  db: Database,
  profiles: Providers,
  a: Access,
  j: Job,
  guard: Recheck,
): Promise<Progress> {
  const hosting = checkProvider(profiles.hosting, "hosting");
  const plan = await validateActivation(db, a, j, profiles);
  const source = await snapshot(db, a.app, plan.version);
  const version = await versionFor(db, a.app, plan.version);
  const previous = a.app.releaseId ? await active(db, a.app) : undefined;
  const previousFiles = plan.priorSchema ? (await snapshot(db, a.app, plan.priorSchema)).files : {};
  const restored = plan.restored ? await releaseFor(db, a.app, plan.restored) : undefined;
  const scope = scopeOf(a.app);
  const git = a.app.source.repository ? sourceRef({ ...a.app.source, gitSha: source.gitSha }) : undefined;
  const buildId =
    git && !restored && hosting.verifySource
      ? await hosting.verifySource(git, guard, j.attempts === 1 || j.result.code === "build_setup")
      : undefined;
  let computeCost = 0;
  let schemaRevision: string | undefined;
  let functions: import("./expressions").EdgeReceipt | undefined;
  if (
    a.app.backend === "managed" ||
    Object.keys(version.migrationHashes).length ||
    Object.keys(migrationsOf(previousFiles)).length
  ) {
    const projectId = await managedBackend(db, a.app);
    const backend = checkProvider(profiles.database, "backend");
    const receipt = await backend.promote(
      scope,
      { projectId, files: source.files, previous: previousFiles, releaseKey: j.id, restore: !!restored },
      guard,
    );
    if (!receipt.compatible) throw invalid("schema_incompatible");
    computeCost = receipt.spentCents ?? 0;
    schemaRevision = receipt.lastApplied;
    functions = receipt.functions;
    if (version.manifest.functions && !functions) throw invalid("function_unavailable");
  }
  await guard();
  const receipt = await hosting.deploy(
    scope,
    {
      key: j.id,
      files: JSON.parse(version.artifact),
      manifest: version.manifest,
      digest: version.digest,
      previous: previous?.release.providerId ?? undefined,
      restore: restored?.providerId ?? undefined,
      audience: a.app.audience,
      git,
    },
    guard,
  );
  if (!receipt.verified || receipt.digest !== version.digest || !receipt.deployment)
    throw new ProviderFailure("unknown", "deployment_unverified");
  return {
    providerId: receipt.deployment,
    spentCents: computeCost + (receipt.spentCents ?? j.estimatedCents),
    data: { ...receipt, buildId, schemaRevision, functions, compatible: true },
  };
}

async function executeStudioJob(
  db: Database,
  profiles: Providers,
  a: Access,
  j: Job,
  guard: Recheck,
): Promise<Progress> {
  const { app } = a;
  const scope = scopeOf(app);
  if (j.kind === "provision_repository") {
    const repo = await checkProvider(profiles.source, "github").provision(
      db,
      scope,
      String(j.request.installationId),
      String(j.request.owner),
      j.id,
      (await snapshot(db, app, app.head)).files,
      guard,
    );
    return { data: sourceRef({ ...repo }), providerId: repo.repoId };
  }
  if (j.kind === "provision_backend") {
    // Stable project identity is the app ID. The provider must reconcile by this key before creating.
    const result = await checkProvider(profiles.database, "backend").provision(scope, j, guard);
    if (result.region !== j.request.region) throw new ProviderFailure("unknown", "region_mismatch");
    return {
      data: { region: result.region },
      providerId: cleanId.parse(result.projectId),
      spentCents: result.spentCents,
    };
  }
  if (releaseJobs.includes(j.kind)) return deployStudioJob(db, profiles, a, j, guard);
  if (domainJobs.includes(j.kind)) {
    const data = await domainReceipt(db, profiles, a, j, guard);
    return { data, providerId: data.providerId };
  }
  const p = requestOf(j);
  if (p.kind === "provision_backend") throw invalid("invalid_job");
  const draft = await draftFor(db, a, p.draftId);
  const sample = { ...scope, draftId: draft.id, key: j.id, revision: draft.head };
  if (p.kind === "integrate" || p.kind === "checks") {
    const { audit } = await candidateInput(db, a, p);
    const { files, candidate, main } = audit.result;
    const sourceDigest = fingerprint(files);
    if (p.kind === "integrate") {
      const result = await checkProvider(profiles.source, "github").integrate(
        db,
        scope,
        sourceRef(app.source),
        files,
        p.digest,
        guard,
      );
      return { data: { ...result, sourceDigest }, pending: result.pending, providerId: result.gitSha };
    }
    const migrations = planMigrations(planMigrations({}, main.files).next, files);
    const declaration = readManifest(files);
    let spentCents = 0;
    let migrationProof: string | undefined;
    if (migrations.added.length || declaration.functions) {
      const backend = checkProvider(profiles.database, "backend");
      const projectId = await managedBackend(db, scope);
      const branch = await backend.test(
        {
          ...sample,
          files,
          revision: candidate,
          previous: main.files,
          projectId,
          canStart: j.attempts === 1 || j.result.code === "backend_setup",
          timeoutSeconds: 300,
        },
        guard,
      );
      if (!branch.passed || !branch.proof) throw invalid("migration_failed");
      spentCents += branch.spentCents ?? 0;
      migrationProof = branch.proof;
    }
    let output: Files | undefined, providerVersion: string | undefined;
    // The built-in static checker parses text and packages approved web assets. No subprocess.
    if (declaration.stack !== "static" || Object.keys(declaration.commands ?? {}).length) {
      const build = await checkProvider(profiles.sandbox, "sandbox").build(
        { ...sample, files, revision: candidate, timeoutSeconds: 300 },
        guard,
      );
      output = build.output;
      providerVersion = cleanId.parse(build.providerVersion);
      spentCents += build.spentCents ?? j.estimatedCents;
    }
    const built = await prepare(files, output);
    return {
      data: {
        passed: true,
        sourceDigest,
        output: JSON.parse(built.artifact),
        digest: built.digest,
        migrationProof,
        migrationsTested: true,
        providerVersion: providerVersion ?? "static",
      },
      spentCents,
    };
  }
  const sandbox = checkProvider(profiles.sandbox, "sandbox");
  const { files } = await snapshot(db, app, draft.head);
  const result = await sandbox.run(
    {
      ...sample,
      kind: p.kind,
      ...("warm" in p ? { warm: p.warm } : {}),
      files,
      timeoutSeconds: p.kind === "command" ? p.seconds : 60,
      ...(p.kind === "command" ? { argv: p.argv, directory: p.directory } : {}),
    },
    guard,
  );
  const data: Record<string, unknown> = {
    exitCode: result.code,
    outputText: safeText(result.output),
    expiresAt: result.expiresAt,
  };
  if (p.kind === "open") {
    if (
      !result.preview ||
      !result.expiresAt ||
      Date.parse(result.expiresAt) <= Date.now() ||
      !Number.isFinite(Date.parse(result.expiresAt)) ||
      Date.parse(result.expiresAt) > Date.now() + 60 * 60 * seconds
    )
      throw invalid("preview_unavailable");
    if (
      p.warm &&
      sandbox.refreshWithinLease &&
      (result.generation !== p.warm ||
        result.preview !== draft.runtime.preview ||
        result.expiresAt !== draft.runtime.expiresAt ||
        (result.spentCents ?? 0) !== 0)
    )
      throw invalid("preview_restart");
    const url = new URL(result.preview);
    if (url.protocol !== "https:" || url.username || url.password || url.origin === new URL(profiles.publicUrl).origin)
      throw invalid("preview_unavailable");
    data.preview = result.preview;
    if (result.generation) data.generation = uuid.parse(result.generation);
  }
  return { providerId: cleanId.parse(result.session), data, spentCents: result.spentCents };
}
async function completeStudioJob(db: Database, profiles: Providers, j: Job, result: Progress) {
  return db.transaction(async (tx) => {
    const a = await verifyStudioJob(tx, j, profiles, true);
    const { app, actor } = a;
    const { data, providerId } = result;
    const spentCents = amount.parse(result.spentCents ?? j.estimatedCents);
    const updatedAt = new Date();
    if (releaseJobs.includes(j.kind)) {
      if (data.verified !== true || data.compatible !== true || !providerId) throw invalid("deployment_unverified");
      return activate(
        tx,
        a,
        j,
        {
          deployment: providerId,
          buildId: typeof data.buildId === "string" ? data.buildId : undefined,
          schemaRevision: typeof data.schemaRevision === "string" ? data.schemaRevision : undefined,
          functions: data.functions ? edgeReceipt.parse(data.functions) : undefined,
          digest: String(data.digest),
          verified: true,
          compatible: true,
          spentCents,
          origin: String(data.origin),
        },
        profiles,
      );
    }
    if (j.kind === "provision_repository") {
      const target = sourceRef(data);
      await tx
        .update(apps)
        .set({
          source: { ...app.source, ...target, setup: "connected", owned: true, actions: false },
          revision: app.revision + 1,
          updatedAt,
        })
        .where(scoped(apps, app));
    } else if (domainJobs.includes(j.kind)) {
      const row = await checkedDomain(tx, a, j);
      const where = scoped(domains, app, eq(domains.hostname, row.hostname));
      if (data.state === "detached") await tx.delete(domains).where(where);
      else
        await tx
          .update(domains)
          .set({ status: String(data.state), providerId, lastChecked: updatedAt })
          .where(where);
    } else if (j.kind === "open" || j.kind === "suspend") {
      const d = await draftFor(tx, a, uuid.parse(j.request.draftId), true);
      if (j.kind === "suspend" || !data.generation || data.generation !== d.runtime.generation)
        await invalidatePreview(tx, d);
      const runtime =
        j.kind === "suspend"
          ? {}
          : {
              providerId,
              live: j.estimatedCents === 0 || profiles.sandbox?.refreshWithinLease === true,
              generation: data.generation,
              expiresAt: data.expiresAt,
              preview: data.preview,
              head: d.head,
            };
      await tx
        .update(drafts)
        .set({
          runtime,
          updatedAt,
          ...(j.kind === "suspend" && draftRunning(d) ? { state: "sleeping" as const } : {}),
        })
        .where(scoped(drafts, d, eq(drafts.id, d.id)));
    }
    const transient = result.pending && j.attempts < 30;
    const state = result.pending ? (transient ? "queued" : "blocked") : "ready";
    const [saved] = await tx
      .update(jobs)
      .set({
        state,
        lease: null,
        leaseUntil: transient ? new Date(Date.now() + 30_000) : null,
        providerId,
        spentCents: result.pending ? null : spentCents,
        updatedAt,
        result: {
          ...data,
          ...(result.pending ? { code: "github_review" } : {}),
          ...(spentCents > j.estimatedCents ? { code: "estimate_exceeded" } : {}),
        },
      })
      .where(activeLease(j))
      .returning();
    if (!saved) throw new ConflictError("Lease expired while processing the result");
    if (j.kind === "integrate" && !result.pending) {
      const p = requestOf(j);
      if (p.kind !== "integrate") throw invalid("invalid_job");
      const accepted = await acceptDraft(tx, actor, {
        appId: p.appId,
        draftId: p.draftId,
        expected: p.expected,
        main: p.main,
        digest: p.digest,
      });
      if (accepted.state !== "accepted") throw new ConflictError("The accepted revision changed");
      const promoted =
        accepted.automatic && !j.request.client
          ? await publishAccepted(tx, actor, j.appId, accepted.version, profiles.rates.deploy, profiles)
          : undefined;
      const record = { ...saved.result, version: accepted.version, publicationJob: promoted?.jobId };
      await tx.update(jobs).set({ result: record }).where(sameJob(j));
    }
    await event(tx, actor, app.appId, "provider_" + j.kind, {
      jobId: j.id,
      environment: j.environment,
      outcome: state,
    });
    return jobSummary(saved);
  });
}
export function classifyFailure(error: unknown) {
  if (error instanceof ProviderFailure) return error;
  if (error instanceof ForbiddenError || error instanceof NotFoundError)
    return new ProviderFailure("refused", "access_changed");
  if (error instanceof ConflictError) return new ProviderFailure("conflict", "revision_changed");
  if (error instanceof ValidationError || error instanceof ZodError) return invalid("invalid_project");
  return new ProviderFailure("unknown", "provider_unconfirmed");
}
async function failedStudioJob(db: Database, j: Job, error: unknown, providerReturned: boolean) {
  const issue = classifyFailure(error);
  const deferred = (issue.kind === "busy" && j.attempts < 5) || (issue.kind === "waiting" && j.attempts < 60);
  const uncertain = issue.kind === "unknown" || providerReturned;
  const state = uncertain
    ? "unknown"
    : deferred
      ? "queued"
      : ["refused", "unconfigured", "busy", "waiting"].includes(issue.kind)
        ? "blocked"
        : "failed";
  const leaseUntil =
    state === "queued" ? new Date(Date.now() + (issue.retryAfterMs ?? 10_000) * Math.min(j.attempts, 4)) : null;
  const code = /^[a-z][a-z0-9_]{0,72}$/.test(issue.reason) ? issue.reason : "provider_error";
  return db.transaction(async (tx) => {
    const [job] = await tx
      .update(jobs)
      .set({ state, result: { code, lastApplied: issue.lastApplied }, lease: null, leaseUntil, updatedAt: new Date() })
      .where(activeLease(j))
      .returning();
    if (!job) return;
    if (state === "failed" && domainJobs.includes(j.kind) && j.kind !== "detach_domain") {
      await tx
        .update(domains)
        .set({ status: "failed", lastChecked: new Date() })
        .where(
          scoped(
            domains,
            j,
            eq(domains.hostname, String(j.request.hostname)),
            eq(domains.challenge, String(j.request.challenge)),
          ),
        );
    }
    await event(tx, subject(j), j.appId, "provider_" + j.kind, {
      jobId: j.id,
      environment: j.environment,
      outcome: state,
    });
    return jobSummary(job);
  });
}
export async function workOnce(db: Database, source: Providers | ((org: string) => Providers), scope?: Scope) {
  const j = await claimStudioJob(db, scope);
  if (!j) return;
  let returned = false;
  try {
    const profiles = typeof source === "function" ? source(j.orgId) : source;
    const a = await verifyStudioJob(db, j, profiles);
    const guard = async () => {
      await verifyStudioJob(db, j, profiles);
    };
    const result = await executeStudioJob(db, profiles, a, j, guard);
    returned = true;
    return await completeStudioJob(db, profiles, j, result);
  } catch (error) {
    return failedStudioJob(db, j, error, returned);
  }
}
