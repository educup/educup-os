import { type Database, desc, eq, inArray } from "@agenteschat/db";
import { z } from "zod";
import { ConflictError, ForbiddenError } from "../errors";
import {
  access,
  administer,
  apps,
  branch,
  type Caller,
  checkRevision,
  drafts,
  event,
  jobs,
  membership,
  need,
  policy,
  scoped,
  scopeOf,
  sessionOnly,
  sha,
  uuid,
  version,
} from "./access";
import { jobSummary } from "./activation";
import { createProject, enqueueRepository, lockBudget, project } from "./catalog";
import { newDraft, openDraft, updateDraft } from "./drafts";
import { gitTarget, sourceRef } from "./github";
import { inspectRepository } from "./manifest";
import { checkProvider, type Providers, type RepoSnapshot } from "./providers";
import { delta, draftFor, fingerprint, snapshot, studioCheckpoint } from "./source";

export const repoInput = gitTarget.strict();
export const intake = repoInput.extend({ mode: z.enum(["import", "link"]), project, confirmation: sha });
export const repoLink = repoInput.extend({ appId: uuid, expected: version, head: sha, confirmation: sha });
export const fromBranch = newDraft.extend({ branch, expected: z.string().regex(/^[0-9a-f]{40}$/) });
export const repoPage = z.object({ appId: uuid, page: z.number().int().min(1).max(100).default(1) }).strict();

async function allowed(db: Database, actor: Caller, id?: string) {
  const m = await membership(db, actor);
  if (
    !administer(m) ||
    (actor.principal && (!actor.principal.rights.includes("create") || actor.principal.appId !== null))
  )
    throw new ForbiddenError();
  const rules = await policy(db, actor.orgId);
  if (id && rules.installationId !== id) throw new ForbiddenError("Choose the workspace installation");
  return rules;
}
export async function repositoryOptions(db: Database, actor: Caller, profiles: Providers) {
  sessionOnly(actor);
  await allowed(db, actor);
  return profiles.source ? profiles.source.installations(db, actor.orgId) : [];
}
function report(data: RepoSnapshot) {
  const { files, ...meta } = data;
  const analysis = inspectRepository(files);
  return { ...meta, ...analysis, confirmation: fingerprint({ meta, digest: analysis.digest }) };
}
async function readRepo(db: Database, actor: Caller, profiles: Providers, target: z.infer<typeof repoInput>) {
  const configuration = await allowed(db, actor, target.installationId);
  if (
    !configuration.repositoryOwner ||
    target.repository.split("/")[0]?.toLowerCase() !== configuration.repositoryOwner.toLowerCase()
  )
    throw new ForbiddenError();
  const repo = await checkProvider(profiles.source, "github").connect(db, actor.orgId, target);
  if (!repo.private) throw new ForbiddenError("Choose a private workspace repository");
  await allowed(db, actor, target.installationId);
  return repo;
}
export async function inspectSourceRepo(
  db: Database,
  actor: Caller,
  profiles: Providers,
  input: z.infer<typeof repoInput>,
) {
  return report(await readRepo(db, actor, profiles, repoInput.parse(input)));
}
export async function importProject(db: Database, actor: Caller, profiles: Providers, input: z.infer<typeof intake>) {
  const { project, mode, confirmation, ...target } = intake.parse(input);
  if (mode === "link") sessionOnly(actor);
  const repo = await readRepo(db, actor, profiles, target);
  checkRevision(report(repo).confirmation, confirmation);
  return createProject(db, actor, project, { ...repo, mode }, profiles);
}
/** Explicit reconnection is a new baseline. Never modify the remote ref or the active release. */
export async function linkSource(db: Database, actor: Caller, profiles: Providers, input: z.infer<typeof repoLink>) {
  sessionOnly(actor);
  const { appId, head, expected, confirmation, ...target } = repoLink.parse(input);
  need(await access(db, actor, appId), "source", "configure");
  const remote = await readRepo(db, actor, profiles, target);
  const info = report(remote);
  checkRevision(info.confirmation, confirmation);
  return db.transaction(async (tx) => {
    await lockBudget(tx, actor.orgId);
    const a = await access(tx, actor, appId, true);
    need(a, "source", "configure");
    const rules = await allowed(tx, actor, remote.installationId);
    if (rules.repositoryOwner?.toLowerCase() !== remote.repository.split("/")[0]?.toLowerCase())
      throw new ForbiddenError();
    const { app } = a;
    checkRevision(app.head, head);
    checkRevision(app.revision, expected);
    const [pending] = await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        scoped(
          jobs,
          app,
          inArray(jobs.state, ["working", "unknown", "queued"]),
          inArray(jobs.kind, ["integrate", "publish", "rollback", "provision_repository"]),
        ),
      )
      .limit(1);
    if (pending) throw new ConflictError("Reconcile provider work first");
    const same = app.source.repoId === remote.repoId;
    const next = await studioCheckpoint(tx, actor, appId, remote.files, {
      parent: head,
      message: "Connect repository branch",
      gitSha: remote.gitSha,
    });
    const { files, private: _visibility, ...binding } = remote;
    const source = {
      ...app.source,
      ...binding,
      kind: same && app.source.owned ? "managed" : "link",
      owned: same && !!app.source.owned,
      setup: "connected",
      warnings: info.warnings,
    };
    await tx
      .update(apps)
      .set({ source, head: next, automatic: false, revision: expected + 1, updatedAt: new Date() })
      .where(scoped(apps, app));
    await tx
      .update(drafts)
      .set({ reviews: {}, runtime: {} })
      .where(scoped(drafts, app, inArray(drafts.state, ["active", "sleeping", "submitted", "conflict"])));
    await event(tx, actor, appId, "source_connect", { revision: next });
    return { revision: expected + 1, head: next, changed: delta((await snapshot(tx, app, head)).files, files).length };
  });
}
export async function provisionRepo(db: Database, actor: Caller, appId: string, head: string) {
  sessionOnly(actor);
  return db.transaction(async (tx) => {
    await lockBudget(tx, actor.orgId);
    const { installationId, repositoryOwner } = await allowed(tx, actor);
    const a = await access(tx, actor, appId, true);
    need(a, "configure", "source");
    checkRevision(a.app.head, head);
    if (!installationId || !repositoryOwner || a.app.source.repository || a.app.source.kind !== "managed")
      throw new ConflictError("Choose a workspace GitHub organization for this project");
    const [existing] = await tx
      .select()
      .from(jobs)
      .where(scoped(jobs, a.app, eq(jobs.kind, "provision_repository")))
      .orderBy(desc(jobs.createdAt))
      .limit(1);
    if (existing && !["failed", "blocked", "cancelled"].includes(existing.state)) return jobSummary(existing);
    if (
      existing &&
      existing.request.owner === repositoryOwner &&
      existing.request.installationId === installationId &&
      existing.request.head === head &&
      existing.state !== "cancelled"
    ) {
      const [retry] = await tx
        .update(jobs)
        .set({ state: "queued", lease: null, leaseUntil: null, updatedAt: new Date() })
        .where(scoped(jobs, a.app, eq(jobs.id, existing.id)))
        .returning();
      if (retry) return jobSummary(retry);
    }
    const job = await enqueueRepository(tx, actor, a.app, installationId, repositoryOwner);
    if (!job) throw new ConflictError("A repository request already exists");
    await event(tx, actor, appId, "source_provision", { jobId: job.id, revision: head });
    return jobSummary(job);
  });
}
export async function sourceBranches(
  db: Database,
  actor: Caller,
  profiles: Providers,
  input: z.infer<typeof repoPage>,
) {
  const { appId, page } = repoPage.parse(input);
  const a = await access(db, actor, appId);
  need(a, "source");
  const target = sourceRef(a.app.source);
  const data = await checkProvider(profiles.source, "github").browse(db, a.app, target, page);
  const after = await access(db, actor, appId);
  need(after, "source");
  checkRevision(after.app.revision, a.app.revision);
  return {
    ...data,
    current: target.branch,
    revision: target.gitSha,
    repository: target.repository,
    url: "https://github.com/" + target.repository,
  };
}
export async function checkoutContribution(
  db: Database,
  actor: Caller,
  profiles: Providers,
  input: z.infer<typeof fromBranch>,
) {
  const { branch, expected, ...p } = fromBranch.parse(input);
  const a = await access(db, actor, p.appId);
  need(a, "source", "edit");
  const target = sourceRef(a.app.source);
  const remote = await checkProvider(profiles.source, "github").connect(db, actor.orgId, { ...target, branch });
  if (remote.repoId !== target.repoId || !remote.private) throw new ForbiddenError();
  checkRevision(remote.gitSha, expected);
  const base = p.base ?? a.app.head;
  await openDraft(db, actor, { ...p, base });
  return db.transaction(async (tx) => {
    const current = await access(tx, actor, p.appId, true);
    need(current, "edit", "source");
    checkRevision(current.app.head, base);
    checkRevision(current.app.revision, a.app.revision);
    const d = await draftFor(tx, current, p.draftId, true);
    const message = "Import Git branch " + branch;
    if (d.head !== d.base) {
      const old = await snapshot(tx, d, d.head);
      if (old.gitSha !== remote.gitSha || old.parent !== base)
        throw new ConflictError("Choose a new draft for this branch");
      return { draftId: d.id, head: d.head };
    }
    const head = await studioCheckpoint(tx, actor, d.appId, remote.files, {
      parent: base,
      draftId: d.id,
      gitSha: remote.gitSha,
      message,
    });
    await updateDraft(tx, current, d, { head }, "branch_import");
    return { draftId: d.id, head };
  });
}
/** Authorize before the potentially slow Git download and again before handing out the bytes. */
export async function exportRepository(db: Database, actor: Caller, profiles: Providers, appId: string) {
  sessionOnly(actor);
  const a = await access(db, actor, uuid.parse(appId));
  need(a, "source", "configure");
  if (!a.app.source.repository) throw new ConflictError("Connect a repository before exporting Git history");
  const target = sourceRef(a.app.source);
  const archive = await checkProvider(profiles.source, "github").exportHistory(db, scopeOf(a.app), target);
  const after = await access(db, actor, appId);
  need(after, "source", "configure");
  checkRevision(after.app.revision, a.app.revision);
  checkRevision(after.app.head, a.app.head);
  await event(db, actor, appId, "history_export", { revision: a.app.head });
  return { fileName: "app-" + appId + ".bundle", base64: archive.toString("base64"), revision: target.gitSha };
}
