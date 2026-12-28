import { and, count, type Database, desc, type Executor, eq, inArray, isNull, schema, sql } from "@agenteschat/db";
import { z } from "zod";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { workspaceCatalog } from "../workspace-apps";
import {
  type Access,
  type App,
  access,
  administer,
  amount,
  apps,
  audience,
  type Caller,
  canCreate,
  catalogPolicy,
  checkRevision,
  credentials,
  drafts,
  event,
  type Files,
  grant,
  id,
  jobs,
  label,
  membership,
  need,
  policies,
  policy,
  preferences,
  releases,
  rightsFor,
  scoped,
  secrets,
  sessionOnly,
  uuid,
  validateGrants,
  version,
  versions,
} from "./access";
import { inspectRepository } from "./manifest";
import type { HostLimits } from "./providers";
import { fingerprint, studioCheckpoint } from "./source";
import { starter, template, templates } from "./starters";

export const project = z
  .object({
    appId: uuid,
    name: label,
    description: z.string().trim().max(1000),
    category: label,
    template,
    framework: z.enum(["static", "vite"]).optional(),
    audience,
    backend: z.enum(["static", "managed", "external"]),
  })
  .strict();
export const catalogQuery = z
  .object({
    appId: uuid.optional(),
    filter: z.enum(["all", "favorites", "recent", "mine", "manage", "pinned"]).default("all"),
    query: z.string().max(96).default(""),
    offset: version.default(0),
    limit: z.number().int().min(1).max(100).default(50),
  })
  .strict();
export const appSettings = z
  .object({
    appId: uuid,
    expected: version,
    name: label,
    description: z.string().trim().max(1000),
    category: label,
    audience,
    grants: z.array(grant).max(250),
    review: z.boolean(),
    automatic: z.boolean(),
    budgetCents: amount,
  })
  .strict();
export type Project = z.infer<typeof project>;

function checkDelivery(limits: HostLimits, target: { audience: string; backend?: string }) {
  if (limits.internalOnly && (["public", "hybrid"].includes(target.audience) || target.backend === "managed"))
    throw new ForbiddenError("Only internal apps with an existing or static backend are enabled");
}
export async function lockBudget(db: Executor, orgId: string) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`studio-budget:${orgId}`}))`);
}

export async function savePolicy(
  db: Database,
  actor: Caller,
  input: z.infer<typeof catalogPolicy>,
  limits: HostLimits = {},
) {
  sessionOnly(actor);
  const { expected, ...change } = catalogPolicy.parse(input);
  if (Boolean(change.installationId) !== Boolean(change.repositoryOwner))
    throw new ValidationError("Choose both the installation and its organization");
  return db.transaction(async (tx) => {
    const { orgId } = actor;
    await lockBudget(tx, orgId);
    const m = await membership(tx, actor);
    if (m.role !== "owner") throw new ForbiddenError();
    if (limits.monthlyLimitCents !== undefined && change.budgetCents > limits.monthlyLimitCents)
      throw new ValidationError("Workspace budget exceeds the host limit");
    const current = await policy(tx, orgId);
    checkRevision(current.revision, expected);
    const update = { ...change, revision: expected + 1, updatedAt: new Date() };
    await tx
      .insert(policies)
      .values({ orgId, ...update })
      .onConflictDoUpdate({ target: policies.orgId, set: update });
    await event(tx, actor, orgId, "policy", { revision: update.revision });
    return { revision: update.revision };
  });
}

export async function proposal(db: Database, actor: Caller, input: Project, limits: HostLimits = {}) {
  const p = project.parse(input);
  checkDelivery(limits, p);
  const m = await membership(db, actor);
  const rules = await policy(db, actor.orgId);
  if (!canCreate(actor, m, rules)) throw new ForbiddenError();
  return {
    appId: p.appId,
    backend: p.backend,
    template: p.template,
    framework: p.framework ?? "static",
    audience: p.audience,
    region: rules.region,
    repositoryOwner: rules.repositoryOwner,
    managedSource: !!rules.installationId,
    requiresSpendApproval: p.backend === "managed",
    creationCents: 0,
    hostingEstimateRequired: p.backend === "managed" || ["public", "hybrid"].includes(p.audience),
    requiresReview: rules.review,
    warnings: [
      ...(!rules.installationId ? ["github_setup"] : []),
      ...(p.backend === "managed" ? ["backend_approval"] : []),
    ],
  };
}

export function summary(app: App, rights: Access["rights"]) {
  const source = rights.has("source");
  return {
    kind: "managed" as const,
    appId: app.appId,
    name: app.name,
    category: app.category,
    description: app.description,
    audience: app.audience,
    ownerId: app.ownerId,
    rights: [...rights],
    ...(source ? { head: app.head, template: app.template, backend: app.backend } : {}),
    revision: app.revision,
    releaseId: app.releaseId,
    updatedAt: app.updatedAt.toISOString(),
  };
}
export async function catalog(db: Database, actor: Caller, query: z.input<typeof catalogQuery> = {}) {
  const { appId, filter, query: term, offset, limit } = catalogQuery.parse(query);
  const { orgId, userId } = actor;
  const m = await membership(db, actor);
  const [rules, managed, prefs, links] = await Promise.all([
    policy(db, orgId),
    db
      .select()
      .from(apps)
      .where(and(eq(apps.orgId, orgId), isNull(apps.archivedAt))),
    db
      .select()
      .from(preferences)
      .where(and(eq(preferences.orgId, orgId), eq(preferences.userId, userId))),
    actor.principal ? Promise.resolve({ items: [], manage: false }) : workspaceCatalog(db, userId, orgId),
  ]);
  const byId = new Map(prefs.map((p) => [p.appId, p]));
  const visible = [
    ...managed.flatMap((app) => {
      const rights = rightsFor(app, actor, m);
      return rights.size ? [summary(app, rights)] : [];
    }),
    ...links.items.map((link) => ({
      kind: "link" as const,
      appId: link.id,
      ownerId: link.ownerId,
      name: link.name,
      category: link.category,
      description: "",
      audience: link.audience,
      url: link.url,
      rights: links.manage ? ["run", "archive"] : ["run"],
    })),
  ]
    .map((item) => {
      const pref = byId.get(item.appId);
      return {
        ...item,
        pinned: !!pref?.pinned,
        favorite: !!pref?.favorite,
        openedAt: pref?.openedAt?.toISOString() ?? null,
      };
    })
    .filter((item) => {
      if (appId && item.appId !== appId) return false;
      if (![item.name, item.category].some((x) => x.toLowerCase().includes(term.toLowerCase()))) return false;
      switch (filter) {
        case "mine":
          return item.ownerId === userId;
        case "favorites":
          return item.favorite;
        case "pinned":
          return item.pinned;
        case "manage":
          return item.rights.some((r) => !["run", "team", "records", "decide"].includes(r));
        case "recent":
          return item.openedAt !== null;
        default:
          return true;
      }
    })
    .sort(
      (a, b) =>
        (filter === "recent"
          ? (b.openedAt ?? "").localeCompare(a.openedAt ?? "")
          : Number(b.pinned) - Number(a.pinned)) ||
        a.name.localeCompare(b.name) ||
        a.appId.localeCompare(b.appId),
    );
  return {
    items: visible.slice(offset, offset + limit),
    total: visible.length,
    next: offset + limit < visible.length ? offset + limit : null,
    canCreate: canCreate(actor, m, rules),
    manageLinks: links.manage,
    ...(administer(m) && !actor.principal && rules.installationId && rules.repositoryOwner
      ? { repository: { installationId: rules.installationId, owner: rules.repositoryOwner } }
      : {}),
    templates,
    review: rules.review,
    region: rules.region,
    ...(m.role === "owner" && !actor.principal ? { policy: rules } : {}),
  };
}

export async function prefer(
  db: Database,
  actor: Caller,
  appId: string,
  change: { pinned?: boolean; favorite?: boolean; opened?: boolean },
) {
  sessionOnly(actor);
  const { orgId, userId } = actor;
  return db.transaction(async (tx) => {
    const [managed] = await tx.select({ id: apps.appId }).from(apps).where(scoped(apps, { orgId, appId }));
    if (managed) {
      const a = await access(tx, actor, appId);
      if (change.opened) need(a, "run");
    } else await workspaceCatalog(tx, userId, orgId, appId);
    const set = {
      ...(change.pinned !== undefined ? { pinned: change.pinned } : {}),
      ...(change.favorite !== undefined ? { favorite: change.favorite } : {}),
      ...(change.opened ? { openedAt: new Date() } : {}),
    };
    if (!Object.keys(set).length) throw new ValidationError("Expected a preference");
    await tx
      .insert(preferences)
      .values({ orgId, appId, userId, ...set })
      .onConflictDoUpdate({ target: [preferences.orgId, preferences.userId, preferences.appId], set });
    return { appId };
  });
}

export type Imported = {
  files: Files;
  gitSha: string;
  repository: string;
  branch: string;
  installationId: string;
  mode: "import" | "link";
  repoId: string;
  protected: boolean;
  actions: boolean | null;
};
export async function createProject(
  db: Database,
  actor: Caller,
  input: Project,
  imported?: Imported,
  limits: HostLimits = {},
) {
  const p = project.parse(input);
  checkDelivery(limits, p);
  const { orgId, userId } = actor;
  const { appId } = p;
  const signature = fingerprint({
    p,
    source: imported
      ? {
          repo: imported.repository,
          id: imported.repoId,
          installation: imported.installationId,
          sha: imported.gitSha,
          branch: imported.branch,
          mode: imported.mode,
        }
      : null,
  });
  return db.transaction(async (tx) => {
    await lockBudget(tx, orgId);
    const m = await membership(tx, actor);
    const rules = await policy(tx, orgId);
    if (!canCreate(actor, m, rules) || (imported && !administer(m))) throw new ForbiddenError();
    const [previous] = await tx.select().from(apps).where(scoped(apps, { orgId, appId }));
    if (previous) {
      if (previous.ownerId !== userId || previous.archivedAt) throw new NotFoundError();
      if (previous.source.initial !== signature) throw new ConflictError("Use a new project id for changed inputs");
      return summary(previous, rightsFor(previous, actor, m));
    }
    const [n] = await tx
      .select({ total: count() })
      .from(apps)
      .where(and(eq(apps.orgId, orgId), isNull(apps.archivedAt)));
    if ((n?.total ?? 0) >= rules.appLimit) throw new ConflictError("Workspace app limit reached", "app_limit");
    const files = imported?.files ?? starter(p.name, p.description, p.template, p.framework);
    const report = inspectRepository(files);
    const source = imported
      ? {
          initial: signature,
          kind: imported.mode,
          ...(imported.mode === "link"
            ? {
                repository: imported.repository,
                branch: imported.branch,
                installationId: imported.installationId,
                gitSha: imported.gitSha,
                repoId: imported.repoId,
                protected: imported.protected,
                actions: imported.actions,
                setup: "connected",
              }
            : {
                origin: { repository: imported.repository, branch: imported.branch, gitSha: imported.gitSha },
                setup: "detached",
              }),
          owned: false,
          warnings: report.warnings,
        }
      : {
          initial: signature,
          kind: "managed",
          framework: p.framework ?? "static",
          branch: "main",
          owned: false,
          setup: rules.repositoryOwner ? "pending" : "unconfigured",
        };
    const { framework: _framework, ...metadata } = p;
    const [inserted] = await tx
      .insert(apps)
      .values({ ...metadata, orgId, ownerId: userId, head: "", source, review: rules.review, automatic: false })
      .onConflictDoNothing()
      .returning();
    if (!inserted) throw new ConflictError("Choose a fresh app identifier");
    const head = await studioCheckpoint(tx, actor, appId, files, {
      parent: null,
      message: imported ? "Import repository" : "Create project",
      gitSha: imported?.gitSha,
    });
    await tx.update(apps).set({ head }).where(scoped(apps, inserted));
    if (!imported && rules.installationId && rules.repositoryOwner) {
      await enqueueRepository(tx, actor, { ...inserted, head }, rules.installationId, rules.repositoryOwner);
    }
    await event(tx, actor, appId, imported ? "import" : "create", { revision: head });
    return summary({ ...inserted, head }, rightsFor(inserted, actor, m));
  });
}

export async function enqueueRepository(tx: Database, actor: Caller, app: App, installationId: string, owner: string) {
  const request = { head: app.head, installationId, owner, client: actor.principal?.id ?? null };
  const hash = fingerprint(request);
  const [saved] = await tx
    .insert(jobs)
    .values({
      orgId: app.orgId,
      appId: app.appId,
      actorId: actor.userId,
      state: "queued",
      kind: "provision_repository",
      environment: "source",
      requestKey: "repository:" + hash,
      fingerprint: hash,
      request,
    })
    .onConflictDoNothing()
    .returning();
  return saved;
}

export async function context(db: Database, actor: Caller, appId: string) {
  const a = await access(db, actor, appId);
  const { app, rights } = a;
  const rules = await policy(db, app.orgId);
  const c = summary(app, rights);
  // An initial checkpoint is editable, but only an integrated revision is a release candidate.
  const [candidate] = rights.has("source")
    ? await db
        .select({ active: releases.id })
        .from(versions)
        .leftJoin(
          releases,
          scoped(
            releases,
            app,
            eq(releases.sha, versions.sha),
            eq(releases.environment, "production"),
            app.releaseId ? eq(releases.id, app.releaseId) : sql`false`,
          ),
        )
        .where(scoped(versions, app, eq(versions.sha, app.head)))
        .limit(1)
    : [];
  const [links] = await db
    .select({ state: jobs.state })
    .from(jobs)
    .where(scoped(jobs, app, eq(jobs.kind, "provision_repository")))
    .orderBy(desc(jobs.updatedAt))
    .limit(1);
  return {
    ...c,
    ...(rights.has("source")
      ? {
          source: app.source,
          releaseStage: candidate ? (candidate.active ? "live" : "accepted") : "draft",
          repositoryStatus: links?.state ?? app.source.setup,
          automatic: app.automatic,
          review: app.review,
          effectiveReview: app.review || rules.review,
          effectiveAutomatic: app.automatic && rules.automatic,
        }
      : {}),
    ...(rights.has("access")
      ? { grants: app.grants, transfer: app.transfer, review: app.review, automatic: app.automatic }
      : {}),
    ...(rights.has("spend") || rights.has("access") ? { budgetCents: app.budgetCents } : {}),
  };
}

export async function stopAccess(tx: Database, app: App) {
  const now = new Date();
  await tx
    .update(credentials)
    .set({ revokedAt: now })
    .where(scoped(credentials, app, isNull(credentials.revokedAt)));
  await tx.update(drafts).set({ sharedWith: [], runtime: {}, reviews: {}, updatedAt: now }).where(scoped(drafts, app));
  await tx
    .update(jobs)
    .set({ state: "cancelled", updatedAt: now })
    .where(scoped(jobs, app, sql`${jobs.state} in ('queued','approval','blocked','failed')`));
}
async function disconnect(tx: Database, app: App) {
  await stopAccess(tx, app);
  const now = new Date();
  // A transfer or archive must also remove externally bound callbacks and
  // workspace grants. Never let the new owner inherit the old signing key.
  await tx.delete(schema.studioHooks).where(scoped(schema.studioHooks, app));
  await tx.delete(schema.studioConnections).where(scoped(schema.studioConnections, app));
  const delivery = schema.studioDeliveries;
  await tx
    .update(delivery)
    .set({ state: "cancelled", lease: null, updatedAt: now })
    .where(scoped(delivery, app, inArray(delivery.state, ["queued", "working"])));
}
export async function updateSettings(
  db: Database,
  actor: Caller,
  input: z.infer<typeof appSettings>,
  limits: HostLimits = {},
) {
  sessionOnly(actor);
  const change = appSettings.parse(input);
  return db.transaction(async (tx) => {
    await lockBudget(tx, actor.orgId);
    const a = await access(tx, actor, change.appId, true);
    need(a, "access");
    const { app, rights } = a;
    checkRevision(app.revision, change.expected);
    checkDelivery(limits, change);
    const rules = await policy(tx, app.orgId);
    if (app.audience === "personal" && change.audience !== "personal")
      throw new ConflictError("Review ownership and credentials before sharing", "transfer_required");
    if (app.audience !== "personal" && change.audience === "personal") throw new ForbiddenError();
    if (change.budgetCents !== app.budgetCents) need(a, "spend");
    if (change.budgetCents > Math.min(rules.budgetCents, limits.monthlyLimitCents ?? Infinity))
      throw new ValidationError("App budget exceeds workspace limit");
    if (change.review !== app.review || change.automatic !== app.automatic || change.audience !== app.audience)
      need(a, "publish");
    if ((change.automatic && !rules.automatic) || (!change.review && rules.review))
      throw new ForbiddenError("Workspace publishing policy takes precedence");
    if (
      change.audience !== app.audience &&
      app.releaseId &&
      ["public", "hybrid"].some((kind) => [change.audience, app.audience].includes(kind as App["audience"]))
    )
      throw new ConflictError("Withdraw the release before changing public access");
    if (change.audience === "personal" && change.grants.length)
      throw new ValidationError("Personal projects have a single owner");
    if (
      !administer(a.m) &&
      change.grants.some((g) =>
        g.rights.some(
          (r) =>
            !rights.has(r) || ["access", "spend", "archive", "publish", "domains", "configure", "decide"].includes(r),
        ),
      )
    )
      throw new ForbiddenError();
    await validateGrants(tx, app.orgId, change.grants);
    const { expected, appId, ...fields } = change;
    const [updated] = await tx
      .update(apps)
      .set({ ...fields, revision: expected + 1, transfer: {}, updatedAt: new Date() })
      .where(scoped(apps, app))
      .returning();
    if (!updated) throw new NotFoundError();
    await stopAccess(tx, app);
    await event(tx, actor, appId, "settings", { revision: updated.revision });
    return summary(updated, rightsFor(updated, actor, a.m));
  });
}

export const transfer = z
  .object({ appId: uuid, expected: version, action: z.enum(["propose", "accept", "withdraw"]), ownerId: id })
  .strict();
export async function transferApp(db: Database, actor: Caller, input: z.infer<typeof transfer>) {
  sessionOnly(actor);
  const { appId, expected, action, ownerId } = transfer.parse(input);
  return db.transaction(async (tx) => {
    const m = await membership(tx, actor);
    const [app] = await tx
      .select()
      .from(apps)
      .where(scoped(apps, { appId, orgId: actor.orgId }, isNull(apps.archivedAt)))
      .for("update");
    if (app?.audience !== "personal" || !(actor.userId === app.ownerId || app.transfer.ownerId === actor.userId))
      throw new NotFoundError();
    checkRevision(app.revision, expected);
    const revision = expected + 1;
    const accepting = action === "accept";
    if (accepting) {
      if (
        app.transfer.ownerId !== actor.userId ||
        ownerId !== actor.userId ||
        !administer(m) ||
        app.transfer.head !== app.head ||
        app.transfer.from !== app.ownerId
      )
        throw new ForbiddenError();
    } else if (app.ownerId !== actor.userId) throw new ForbiddenError();
    if (action === "propose" && !administer(await membership(tx, { orgId: actor.orgId, userId: ownerId })))
      throw new ValidationError("Choose a workspace administrator");
    if (action !== "withdraw") {
      const [secret] = await tx.select({ name: secrets.name }).from(secrets).where(scoped(secrets, app)).limit(1);
      if (secret || app.releaseId || app.source.kind === "link")
        throw new ConflictError("Detach personal bindings and withdraw releases before transfer");
    }
    await tx
      .update(apps)
      .set({
        revision,
        transfer: action === "propose" ? { ownerId, from: actor.userId, head: app.head } : {},
        updatedAt: new Date(),
        ...(accepting
          ? { ownerId, audience: "workspace" as const, grants: [], budgetCents: 0, review: true, automatic: false }
          : {}),
      })
      .where(scoped(apps, app));
    if (accepting) await disconnect(tx, app);
    await event(tx, actor, appId, `transfer_${action}`, { revision });
    return { appId, revision };
  });
}

export async function pendingTransfers(db: Database, actor: Caller) {
  sessionOnly(actor);
  if (!administer(await membership(db, actor))) return [];
  return db
    .select({
      appId: apps.appId,
      name: apps.name,
      revision: apps.revision,
      ownerId: apps.ownerId,
      backend: apps.backend,
      budgetCents: apps.budgetCents,
    })
    .from(apps)
    .where(
      and(
        eq(apps.orgId, actor.orgId),
        isNull(apps.archivedAt),
        eq(apps.audience, "personal"),
        sql`${apps.transfer}->>'ownerId'=${actor.userId}`,
      ),
    )
    .limit(100);
}

export async function archiveProject(db: Database, actor: Caller, appId: string, expected: number) {
  sessionOnly(actor);
  return db.transaction(async (tx) => {
    const a = await access(tx, actor, appId, true);
    need(a, "archive");
    checkRevision(a.app.revision, expected);
    const now = new Date();
    await tx
      .update(apps)
      .set({ archivedAt: now, updatedAt: now, revision: expected + 1, releaseId: null })
      .where(scoped(apps, a.app));
    await disconnect(tx, a.app);
    await event(tx, actor, appId, "archive", { revision: expected + 1 });
    return { appId, archived: true };
  });
}

/** Withdraw only the reviewed release. The edge authorizer also consults this pointer for
 * public assets. Retain the physical schema cursor even when the site is offline. */
export async function unpublish(db: Database, actor: Caller, appId: string, expected: string) {
  sessionOnly(actor);
  return db.transaction(async (tx) => {
    const a = await access(tx, actor, appId, true);
    need(a, "publish");
    const { app } = a;
    checkRevision(app.releaseId, expected);
    const now = new Date();
    await tx
      .update(apps)
      .set({ releaseId: null, source: { ...app.source, withdrawnRelease: expected }, updatedAt: now })
      .where(scoped(apps, app));
    await tx
      .update(credentials)
      .set({ revokedAt: now })
      .where(scoped(credentials, app, isNull(credentials.revokedAt), inArray(credentials.kind, ["launch", "session"])));
    await tx
      .update(jobs)
      .set({ state: "cancelled", updatedAt: now })
      .where(
        scoped(
          jobs,
          app,
          inArray(jobs.kind, ["publish", "rollback"]),
          inArray(jobs.state, ["queued", "approval", "blocked", "failed"]),
        ),
      );
    await event(tx, actor, appId, "withdraw_release", { releaseId: expected });
    return { appId, withdrawn: expected };
  });
}
