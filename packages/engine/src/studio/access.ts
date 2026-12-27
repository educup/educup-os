import { and, type Database, type Executor, eq, inArray, isNull, type SQL, schema } from "@agenteschat/db";
import { z } from "zod";
import { recordAudit } from "../audit";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { assertActiveMembership, can, getMembership, type Membership } from "../organizations";

export const {
  studioApps: apps,
  studioPolicies: policies,
  studioCommits: commits,
  studioDrafts: drafts,
  studioVersions: versions,
  studioReleases: releases,
  studioPreferences: preferences,
  studioJobs: jobs,
  studioDomains: domains,
  studioCredentials: credentials,
  studioReceipts: receipts,
  studioRecords: records,
  studioSecrets: secrets,
} = schema;
export type App = typeof apps.$inferSelect;
export type Policy = typeof policies.$inferSelect;
export type Draft = typeof drafts.$inferSelect;
export const draftRunning = ({ state: draftState }: Draft) => draftState === "active";
export type Commit = typeof commits.$inferSelect;
export type Job = typeof jobs.$inferSelect;
export type Files = schema.StudioFileMap;
export type Scope = { orgId: string; appId: string };
export type Caller = {
  orgId: string;
  userId: string;
  /** Absent only for a first-party session or a fresh worker authorization check. */
  principal?: {
    id: string;
    kind: string;
    rights: string[];
    resource: string;
    appId: string | null;
    credentialHash: string;
  };
};
export const appRights = [
  "run",
  "source",
  "edit",
  "review",
  "publish",
  "access",
  "archive",
  "domains",
  "spend",
  "tokens",
  "records",
  "team",
  "decide",
  "configure",
] as const;
export type Right = (typeof appRights)[number];
export const id = z.string().min(1).max(128);
export const uuid = z.uuid();
export const sha = z.string().regex(/^[a-f0-9]{64}$/);
export const nonce = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/);
export const version = z.number().int().nonnegative().max(2_147_483_646);
export const amount = z.number().int().nonnegative().max(100_000_000);
export const label = z
  .string()
  .trim()
  .min(1)
  .max(96)
  .refine((s) => !/\p{Cc}/u.test(s));
export const grant = z
  .object({ kind: z.enum(["user", "role"]), id, rights: z.array(z.enum(appRights)).min(1).max(appRights.length) })
  .strict();
export const audience = z.enum(["personal", "grants", "workspace", "public", "hybrid"]);
export const slug = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/);
export const branch = z
  .string()
  .min(1)
  .max(180)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/)
  .refine(
    (s) =>
      !s.includes("..") &&
      !s.includes("//") &&
      !s.endsWith("/") &&
      !s.endsWith(".") &&
      s.split("/").every((p) => !p.startsWith(".") && !p.endsWith(".lock")),
  );
export const catalogPolicy = z
  .object({
    expected: version,
    membersCreate: z.boolean(),
    appLimit: z.number().int().min(1).max(500),
    budgetCents: amount,
    review: z.boolean(),
    automatic: z.boolean(),
    installationId: z
      .string()
      .regex(/^[1-9][0-9]{0,19}$/)
      .nullable(),
    repositoryOwner: slug.nullable(),
    region: z.string().regex(/^[a-z][a-z0-9-]{1,35}$/),
  })
  .strict();
export const sessionOnly = (actor: Caller) => {
  if (actor.principal) throw new ForbiddenError();
};
export const scopeOf = ({ orgId, appId }: Scope) => ({ orgId, appId });
type Table = Pick<typeof apps, "orgId" | "appId">;
export const scoped = (
  table: { orgId: { name: string }; appId: { name: string } },
  s: Scope,
  ...clauses: Array<SQL | undefined>
) => {
  const t = table as Table;
  return and(eq(t.orgId, s.orgId), eq(t.appId, s.appId), ...clauses);
};

export function checkRevision(actual: string | number | null, expected: string | number | null) {
  if (expected !== actual)
    throw new ConflictError("This version changed. Refresh and review the current revision.", "version_conflict", {
      current: actual,
    });
}

export async function membership(db: Database, actor: Caller) {
  const { orgId, userId } = actor;
  const m = await getMembership(db, userId, orgId, { fresh: true });
  if (!m) throw new ForbiddenError();
  assertActiveMembership(m);
  if (actor.principal) {
    const p = actor.principal;
    if (p.kind === "oauth") {
      const { currentOAuth } = await import("./identity");
      await currentOAuth(db, actor);
      return m;
    }
    const [current] = await db
      .select()
      .from(credentials)
      .where(
        and(
          eq(credentials.orgId, orgId),
          eq(credentials.id, p.id),
          eq(credentials.hash, p.credentialHash),
          eq(credentials.ownerId, userId),
          isNull(credentials.revokedAt),
        ),
      );
    if (
      !current ||
      current.expiresAt.getTime() <= Date.now() ||
      current.appId !== p.appId ||
      current.kind !== p.kind ||
      current.resource !== p.resource ||
      p.rights.some((r) => !current.rights.includes(r))
    )
      throw new ForbiddenError();
    if (current.kind === "session") {
      const { currentSession } = await import("./runtime");
      await currentSession(db, orgId, p.appId, current.binding);
    }
  }
  return m;
}
export async function policy(db: Executor, orgId: string): Promise<Policy> {
  const [stored] = await db.select().from(policies).where(eq(policies.orgId, orgId));
  return (
    stored ?? {
      orgId,
      revision: 0,
      membersCreate: false,
      appLimit: 50,
      budgetCents: 0,
      review: true,
      automatic: false,
      installationId: null,
      repositoryOwner: null,
      region: "auto",
      updatedAt: new Date(0),
    }
  );
}
export const administer = (m: Membership) => can(m, "manage_connectors");
export function canCreate(actor: Caller, m: Membership, settings: Policy) {
  return (
    (!actor.principal || (!actor.principal.appId && actor.principal.rights.includes("create"))) &&
    (administer(m) || settings.membersCreate)
  );
}
export function rightsFor(app: App, actor: Caller, m: Membership) {
  const rights = new Set<Right>();
  const admin = administer(m);
  const owner = app.ownerId === actor.userId;
  if (app.orgId !== actor.orgId || app.archivedAt || (actor.principal?.appId && actor.principal.appId !== app.appId))
    return rights;
  if (owner) {
    for (const r of ["run", "edit", "review", "source", "access", "archive", "tokens", "configure"] as const)
      rights.add(r);
    if (admin) for (const r of appRights) rights.add(r);
  }
  if (["workspace", "hybrid", "public"].includes(app.audience)) rights.add("run");
  if (app.audience !== "personal" && admin) {
    for (const r of ["access", "archive", "review", "publish", "domains", "spend", "tokens", "configure"] as const)
      rights.add(r);
  }
  for (const g of app.grants) {
    if (g.kind === "user" ? g.id !== actor.userId : !m.roleIds.includes(g.id)) continue;
    for (const r of appRights) if (g.rights.includes(r)) rights.add(r);
  }
  if (rights.has("edit") || rights.has("review")) rights.add("source");
  if (actor.principal) for (const r of rights) if (!actor.principal.rights.includes(r)) rights.delete(r);
  return rights;
}
export type Access = { app: App; actor: Caller; m: Membership; rights: Set<Right> };
export function need(a: Access, ...rights: Right[]) {
  if (!rights.every((r) => a.rights.has(r))) throw new ForbiddenError();
}

export async function access(db: Database, actor: Caller, appId: string, write = false): Promise<Access> {
  const read = db
    .select()
    .from(apps)
    .where(scoped(apps, { orgId: actor.orgId, appId }, isNull(apps.archivedAt)));
  const [app] = await (write ? read.for("update") : read);
  const m = await membership(db, actor);
  if (!app) throw new NotFoundError();
  const rights = rightsFor(app, actor, m);
  if (!rights.size) throw new NotFoundError();
  return { app, actor, m, rights };
}

export async function validateGrants(db: Database, orgId: string, grants: schema.StudioGrant[]) {
  const roleIds = grants.filter((g) => g.kind === "role").map((g) => g.id);
  const people = grants.filter((g) => g.kind === "user").map((g) => g.id);
  if (
    new Set(roleIds).size !== roleIds.length ||
    new Set(people).size !== people.length ||
    roleIds.some((i) => !uuid.safeParse(i).success)
  )
    throw new ValidationError("Check the grant targets");
  if (roleIds.length) {
    const t = schema.orgRoles;
    const valid = await db
      .select({ id: t.id })
      .from(t)
      .where(and(eq(t.orgId, orgId), eq(t.kind, "custom"), inArray(t.id, roleIds)));
    if (valid.length !== roleIds.length) throw new ValidationError("Check the role");
  }
  if (people.length) {
    const t = schema.organizationMembers;
    const valid = await db
      .select({ id: t.userId })
      .from(t)
      .where(and(eq(t.orgId, orgId), inArray(t.userId, people)));
    if (valid.length !== people.length) throw new ValidationError("Check the member");
  }
}

/** Events describe the decision. Source, secrets, business arguments and provider payloads stay out of audit. */
export function event(
  db: Executor,
  actor: Caller,
  appId: string,
  action: string,
  details: {
    draftId?: string;
    revision?: string | number;
    jobId?: string;
    releaseId?: string;
    environment?: string;
    outcome?: string;
    receiptId?: string;
    count?: number;
    keyId?: string;
  } = {},
) {
  return recordAudit(db, {
    orgId: actor.orgId,
    actor: { type: "person", id: actor.userId },
    target: { type: "studio_app", id: appId },
    action: `studio.${action}`,
    details: {
      ...details,
      via: actor.principal?.kind ?? "session",
      ...(actor.principal ? { client: actor.principal.id } : {}),
    },
  });
}
