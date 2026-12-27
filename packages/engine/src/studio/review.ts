import { type Database, desc, type Executor, eq, sql } from "@agenteschat/db";
import type { z } from "zod";
import { ConflictError, ForbiddenError, ValidationError } from "../errors";
import {
  type Access,
  access,
  apps,
  type Caller,
  checkRevision,
  type Draft,
  drafts,
  event,
  type Files,
  jobs,
  membership,
  need,
  policy,
  rightsFor,
  scoped,
  scopeOf,
  sessionOnly,
  sha,
  versions,
} from "./access";
import { update, updateDraft } from "./drafts";
import { liveDeveloper } from "./identity";
import { planMigrations, prepare, readManifest } from "./manifest";
import { combine, delta, draftFor, fingerprint, snapshot, studioCheckpoint } from "./source";

export const decision = update.extend({ main: sha, digest: sha });
export type Decision = z.infer<typeof decision>;

export async function composition(db: Executor, a: Access, d: Draft) {
  const [base, branch, main] = await Promise.all([
    snapshot(db, a.app, d.base),
    snapshot(db, a.app, d.head),
    snapshot(db, a.app, a.app.head),
  ]);
  const combined = combine(base.files, branch.files, main.files);
  const changed = delta(main.files, combined.files);
  const manifestChanged = changed.includes("app.yaml") || changed.some((p) => p.startsWith("schemas/"));
  return {
    ...combined,
    main,
    base,
    branch,
    changed,
    manifestChanged,
    candidate: fingerprint({
      appId: a.app.appId,
      base: d.base,
      head: d.head,
      main: a.app.head,
      files: combined.files,
      policy: a.app.revision,
    }),
  };
}

export async function requireCurrentAuthor(db: Database, a: Access, d: Draft) {
  const author = { orgId: a.app.orgId, userId: d.ownerId };
  const current = await membership(db, author);
  if (!rightsFor(a.app, author, current).has("edit")) throw new ForbiddenError("The author lost edit access");
  if (d.agentId && !(await liveDeveloper(db, d.orgId, d.appId, d.ownerId, d.agentId)))
    throw new ForbiddenError("The draft credential is no longer available");
}

export async function remoteEvidence(db: Executor, a: Access, key: string, kind: string) {
  const [latest] = await db
    .select()
    .from(jobs)
    .where(
      scoped(
        jobs,
        a.app,
        eq(jobs.kind, kind),
        eq(jobs.state, "ready"),
        eq(jobs.environment, "draft"),
        sql`${jobs.request}->>'candidate'=${key}`,
      ),
    )
    .orderBy(desc(jobs.updatedAt))
    .limit(1);
  return latest;
}

export async function inspectCandidate(db: Database, a: Access, d: Draft) {
  const { app } = a;
  const scope = await policy(db, app.orgId);
  const result = await composition(db, a, d);
  const { changed, files, main, conflicts, candidate, manifestChanged } = result;
  const details = {
    draftId: d.id,
    base: d.base,
    currentMain: app.head,
    head: d.head,
    candidate,
    changed: changed.slice(0, 200),
    changedCount: changed.length,
    conflicts,
    manifestChanged,
    independentReview: app.review || scope.review,
  };
  if (conflicts.length)
    return {
      status: "conflict" as const,
      result,
      details: { ...details, code: "draft_conflict", canPublish: false, resolution: "review_business_rule" },
    };
  if (changed.some((path) => path.toLowerCase().startsWith(".github/")))
    throw new ForbiddenError("Workflow changes require a separate repository review");
  const baseMigrations = planMigrations({}, main.files).next;
  const migrations = planMigrations(baseMigrations, files);
  const declaration = readManifest(files);
  if (declaration.permissions.includes("storage") && app.backend !== "managed")
    throw new ValidationError("File storage requires a dedicated backend");
  if (declaration.functions && (app.backend !== "managed" || !declaration.permissions.includes("identity")))
    throw new ValidationError("Approve a dedicated backend and sign-in to run app functions");
  const managed = !!app.source.repository;
  const needsRemote =
    declaration.stack !== "static" ||
    managed ||
    !!declaration.functions ||
    migrations.added.length > 0 ||
    changed.some((p) => p.startsWith("supabase/") || p.startsWith("functions/"));
  const external = needsRemote ? await remoteEvidence(db, a, candidate, "checks") : undefined;
  if (
    needsRemote &&
    (external?.result.passed !== true ||
      !external.result.output ||
      external.result.sourceDigest !== fingerprint(files) ||
      (migrations.added.length > 0 && external.result.migrationsTested !== true))
  ) {
    return {
      status: "external" as const,
      result,
      details: {
        ...details,
        code: "isolated_checks_required",
        migrations: migrations.added,
        review: migrations.review,
        canPublish: false,
      },
    };
  }
  const built = await prepare(files, external?.result.output as Files | undefined);
  if (external && external.result.digest !== built.digest)
    throw new ConflictError("The artifact no longer matches its build", "app_build_failed");
  const proof = {
    ...details,
    policy: scope.revision,
    settings: app.revision,
    artifact: built.digest,
    migrations: migrations.added,
    review: migrations.review,
    remote: external?.id ?? null,
  };
  const digest = fingerprint(proof);
  const approval = d.reviews;
  return {
    status: "ready" as const,
    result,
    built,
    details: {
      ...proof,
      digest,
      approved: approval.digest === digest && typeof approval.userId === "string",
      canPublish: false,
    },
  };
}

export async function reviewDraft(db: Database, actor: Caller, input: z.infer<typeof update>) {
  const { appId, draftId, expected } = update.parse(input);
  const a = await access(db, actor, appId);
  const d = await draftFor(db, a, draftId);
  checkRevision(d.head, expected);
  const report = await inspectCandidate(db, a, d);
  return { status: report.status, ...report.details };
}

export async function approveDraft(db: Database, actor: Caller, input: Decision) {
  sessionOnly(actor);
  const { appId, draftId, main, expected, digest } = decision.parse(input);
  return db.transaction(async (tx) => {
    const a = await access(tx, actor, appId, true);
    need(a, "review", "source");
    const d = await draftFor(tx, a, draftId);
    checkRevision(a.app.head, main);
    checkRevision(d.head, expected);
    if (d.state !== "submitted") throw new ConflictError("Only a submitted checkpoint can be reviewed");
    await requireCurrentAuthor(tx, a, d);
    const review = await inspectCandidate(tx, a, d);
    if (review.status !== "ready") throw new ConflictError("Resolve conflicts and pass checks before approval");
    checkRevision(review.details.digest, digest);
    if (review.details.independentReview && d.ownerId === actor.userId)
      throw new ForbiddenError("A different member must review the draft");
    const reviews = { digest, userId: actor.userId, at: new Date().toISOString() };
    await tx
      .update(drafts)
      .set({ reviews })
      .where(scoped(drafts, d, eq(drafts.id, draftId)));
    await event(tx, actor, appId, "approve", { draftId, revision: expected });
    return { digest, approved: true };
  });
}

export async function validateReview(tx: Database, a: Access, d: Draft, digest: string, independent: boolean) {
  const reviewer = d.reviews.userId;
  if (typeof reviewer !== "string" || digest !== d.reviews.digest || (independent && reviewer === d.ownerId))
    throw new ConflictError("This combined revision needs a fresh approval", "review_required");
  const current = await access(tx, { orgId: a.app.orgId, userId: reviewer }, d.appId);
  need(current, "review", "source");
  return reviewer;
}

export async function acceptDraft(db: Database, actor: Caller, input: Decision) {
  const { appId, draftId, expected, main, digest } = decision.parse(input);
  // The app row is the integration queue. The network work has completed outside this transaction.
  return db.transaction(async (tx) => {
    const a = await access(tx, actor, appId, true);
    const { app } = a;
    const draft = await draftFor(tx, a, draftId);
    if (!a.rights.has("review") && !(a.rights.has("edit") && draft.ownerId === actor.userId))
      throw new ForbiddenError();
    if (
      draft.state === "accepted" &&
      draft.head === expected &&
      draft.reviews.digest === digest &&
      draft.reviews.previous === main
    )
      return { state: "accepted" as const, version: String(draft.reviews.version) };
    checkRevision(draft.head, expected);
    if (draft.state !== "submitted") throw new ConflictError("Submit the checked draft before integration");
    await requireCurrentAuthor(tx, a, draft);
    const audit = await inspectCandidate(tx, a, draft);
    if (audit.status === "conflict") {
      await updateDraft(tx, a, draft, { state: "conflict", conflicts: audit.result.conflicts }, "conflict");
      return { state: "conflict" as const, ...audit.details };
    }
    checkRevision(app.head, main);
    if (audit.status !== "ready")
      throw new ConflictError("Run checks against the combined revision", "app_build_required");
    checkRevision(audit.details.digest, digest);
    const reviewer = await validateReview(tx, a, draft, digest, audit.details.independentReview);
    let gitSha: string | undefined;
    if (app.source.repository) {
      const integrated = await remoteEvidence(tx, a, audit.details.candidate, "integrate");
      if (
        !integrated ||
        integrated.request.digest !== digest ||
        typeof integrated.result.gitSha !== "string" ||
        integrated.result.sourceDigest !== fingerprint(audit.result.files)
      )
        throw new ConflictError("Complete the approved repository merge first", "source_merge_required");
      gitSha = integrated.result.gitSha;
    }
    const { built } = audit;
    const accepted = await studioCheckpoint(tx, actor, appId, audit.result.files, {
      parent: main,
      mergedFrom: expected,
      message: draft.title,
      gitSha,
    });
    await tx.insert(versions).values({
      ...scopeOf(app),
      sha: accepted,
      actorId: actor.userId,
      artifact: built.artifact,
      digest: built.digest,
      manifest: { ...built.manifest, operations: built.operations },
      checks: { ...audit.details, reviewer, author: draft.ownerId, credential: draft.agentId, passed: true },
      migrationHashes: built.migrationHashes,
    });
    await tx
      .update(apps)
      .set({ head: accepted, source: gitSha ? { ...app.source, gitSha } : app.source, updatedAt: new Date() })
      .where(scoped(apps, app));
    await updateDraft(
      tx,
      a,
      draft,
      { state: "accepted", reviews: { ...draft.reviews, previous: main, version: accepted } },
      "integrate",
    );
    const rules = await policy(tx, actor.orgId);
    return {
      state: "accepted" as const,
      version: accepted,
      digest: built.digest,
      automatic: app.automatic && rules.automatic,
    };
  });
}
