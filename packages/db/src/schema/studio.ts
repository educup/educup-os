import {
  type AnyPgColumn,
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { organizations } from "./tenancy";

const org = () =>
  uuid()
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" });
const time = () => timestamp({ withTimezone: true });
const created = () => time().notNull().defaultNow();
const key = () => ({ orgId: org(), appId: uuid().notNull() });
const extras = () => jsonb().$type<Record<string, unknown>>().notNull().default({});
export type StudioFileMap = Record<string, string>;
export type StudioGrant = { kind: "user" | "role"; id: string; rights: string[] };

export const studioPolicies = pgTable("studio_policies", {
  orgId: org().primaryKey(),
  revision: integer().notNull().default(1),
  membersCreate: boolean().notNull().default(false),
  appLimit: integer().notNull().default(50),
  budgetCents: integer().notNull().default(0),
  review: boolean().notNull().default(true),
  automatic: boolean().notNull().default(false),
  installationId: text(),
  repositoryOwner: text(),
  region: text().notNull().default("auto"),
  updatedAt: created(),
});

export const studioApps = pgTable(
  "studio_apps",
  {
    ...key(),
    ownerId: text().notNull(),
    name: text().notNull(),
    description: text().notNull(),
    category: text().notNull(),
    template: text().notNull(),
    audience: text().$type<"personal" | "grants" | "workspace" | "public" | "hybrid">().notNull(),
    backend: text().$type<"static" | "managed" | "external">().notNull(),
    revision: integer().notNull().default(1),
    grants: jsonb().$type<StudioGrant[]>().notNull().default([]),
    source: extras(),
    review: boolean().notNull().default(true),
    automatic: boolean().notNull().default(false),
    budgetCents: integer().notNull().default(0),
    head: text().notNull(),
    releaseId: uuid(),
    transfer: extras(),
    createdAt: created(),
    updatedAt: created(),
    archivedAt: time(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.appId] }),
    uniqueIndex("studio_app_global_id").on(t.appId),
    index("studio_owner").on(t.orgId, t.ownerId),
  ],
);

const ref = (t: { orgId: AnyPgColumn; appId: AnyPgColumn }) =>
  foreignKey({ columns: [t.orgId, t.appId], foreignColumns: [studioApps.orgId, studioApps.appId] }).onDelete("cascade");

// Immutable content-addressed checkpoints. No runtime credentials or host paths.
export const studioCommits = pgTable(
  "studio_commits",
  {
    ...key(),
    sha: text().notNull(),
    parent: text(),
    mergedFrom: text(),
    draftId: uuid(),
    actorId: text().notNull(),
    message: text().notNull(),
    files: jsonb().$type<StudioFileMap>().notNull(),
    gitSha: text(),
    createdAt: created(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.appId, t.sha] }),
    ref(t),
    index("studio_history").on(t.orgId, t.appId, t.createdAt),
  ],
);

export const studioDrafts = pgTable(
  "studio_drafts",
  {
    ...key(),
    id: uuid().notNull(),
    ownerId: text().notNull(),
    agentId: text(),
    title: text().notNull(),
    branch: text().notNull(),
    head: text().notNull(),
    base: text().notNull(),
    state: text().$type<"active" | "sleeping" | "submitted" | "conflict" | "accepted" | "discarded">().notNull(),
    reviews: extras(),
    conflicts: jsonb().$type<string[]>().notNull().default([]),
    sharedWith: jsonb().$type<string[]>().notNull().default([]),
    runtime: extras(),
    createdAt: created(),
    updatedAt: created(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.appId, t.id] }),
    ref(t),
    index("studio_draft_owner").on(t.orgId, t.appId, t.ownerId),
  ],
);

export const studioVersions = pgTable(
  "studio_versions",
  {
    ...key(),
    sha: text().notNull(),
    actorId: text().notNull(),
    digest: text().notNull(),
    artifact: text().notNull(),
    manifest: extras(),
    checks: extras(),
    migrationHashes: jsonb().$type<StudioFileMap>().notNull().default({}),
    providerVersion: text(),
    createdAt: created(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.appId, t.sha] }), ref(t)],
);

export const studioReleases = pgTable(
  "studio_releases",
  {
    ...key(),
    id: uuid().notNull().defaultRandom(),
    sha: text().notNull(),
    previous: uuid(),
    restored: uuid(),
    actorId: text().notNull(),
    environment: text().notNull(),
    providerId: text(),
    receipt: extras(),
    createdAt: created(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.appId, t.id] }),
    ref(t),
    index("studio_activation").on(t.orgId, t.appId, t.environment, t.createdAt),
  ],
);

export const studioPreferences = pgTable(
  "studio_preferences",
  {
    ...key(),
    userId: text().notNull(),
    favorite: boolean().notNull().default(false),
    pinned: boolean().notNull().default(false),
    openedAt: time(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId, t.appId] })],
);

export const studioJobs = pgTable(
  "studio_jobs",
  {
    ...key(),
    id: uuid().notNull().defaultRandom(),
    actorId: text().notNull(),
    kind: text().notNull(),
    environment: text().notNull(),
    state: text()
      .$type<"approval" | "queued" | "working" | "ready" | "failed" | "unknown" | "cancelled" | "blocked">()
      .notNull(),
    requestKey: text().notNull(),
    fingerprint: text().notNull(),
    request: extras(),
    result: extras(),
    approvedBy: text(),
    providerId: text(),
    estimatedCents: integer().notNull().default(0),
    spentCents: integer(),
    attempts: integer().notNull().default(0),
    lease: uuid(),
    leaseUntil: time(),
    createdAt: created(),
    updatedAt: created(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.appId, t.id] }),
    ref(t),
    uniqueIndex("studio_job_retry").on(t.orgId, t.appId, t.actorId, t.requestKey),
    index("studio_work").on(t.state, t.updatedAt),
  ],
);

export const studioDomains = pgTable(
  "studio_domains",
  {
    ...key(),
    hostname: text().primaryKey(),
    ownerId: text().notNull(),
    status: text().notNull(),
    challenge: text().notNull(),
    target: text().notNull(),
    providerId: text(),
    lastChecked: time(),
    createdAt: created(),
  },
  (t) => [ref(t), index("studio_domains_app").on(t.orgId, t.appId)],
);

export const studioCredentials = pgTable(
  "studio_credentials",
  {
    orgId: org(),
    appId: uuid(),
    id: uuid().notNull().defaultRandom(),
    hash: text().unique().notNull(),
    resource: text().notNull(),
    kind: text().$type<"personal" | "service" | "launch" | "session" | "preview" | "development" | "oauth">().notNull(),
    ownerId: text().notNull(),
    name: text().notNull(),
    rights: jsonb().$type<string[]>().notNull(),
    binding: extras(),
    createdAt: created(),
    expiresAt: time().notNull(),
    revokedAt: time(),
    lastUsedAt: time(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.id] }), index("studio_credential_owner").on(t.orgId, t.ownerId, t.appId)],
);

export const studioRecords = pgTable(
  "studio_records",
  {
    ...key(),
    environment: text().notNull(),
    collection: text().notNull(),
    id: uuid().notNull(),
    ownerId: text().notNull(),
    teamId: text(),
    revision: integer().notNull().default(1),
    fields: extras(),
    createdAt: created(),
    updatedAt: created(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.appId, t.environment, t.collection, t.id] }),
    ref(t),
    index("studio_data_owner").on(t.orgId, t.appId, t.environment, t.ownerId),
  ],
);

export const studioReceipts = pgTable(
  "studio_receipts",
  {
    ...key(),
    id: uuid().notNull().defaultRandom(),
    actorId: text().notNull(),
    clientId: text().notNull(),
    requestKey: text().notNull(),
    operation: text().notNull(),
    fingerprint: text().notNull(),
    releaseId: uuid(),
    status: text().notNull(),
    args: extras(),
    result: extras(),
    approvedBy: text(),
    createdAt: created(),
    expiresAt: time().notNull(),
    completedAt: time(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.appId, t.id] }),
    ref(t),
    uniqueIndex("studio_receipt_retry").on(t.orgId, t.appId, t.actorId, t.clientId, t.requestKey),
  ],
);

export const studioSecrets = pgTable(
  "studio_secrets",
  {
    ...key(),
    environment: text().notNull(),
    name: text().notNull(),
    version: integer().notNull().default(1),
    encrypted: text().notNull(),
    updatedAt: created(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.appId, t.environment, t.name] }), ref(t)],
);
// The callback URL and signing secret are sealed together. A new id invalidates queued
// sends to the old destination. Delivery records hold minimal event references only.
export const studioHooks = pgTable(
  "studio_hooks",
  {
    ...key(),
    id: uuid().notNull(),
    actorId: text().notNull(),
    origin: text().notNull(),
    encrypted: text().notNull(),
    events: jsonb().$type<string[]>().notNull(),
    nextTick: time(),
    updatedAt: created(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.appId] }), ref(t), index("studio_hook_tick").on(t.nextTick)],
);
export const studioDeliveries = pgTable(
  "studio_deliveries",
  {
    ...key(),
    id: uuid().notNull(),
    hookId: uuid().notNull(),
    releaseId: uuid().notNull(),
    kind: text().notNull(),
    eventKey: text().notNull(),
    payload: extras(),
    state: text().$type<"queued" | "working" | "sent" | "cancelled" | "failed">().notNull(),
    lease: uuid(),
    due: created(),
    attempts: integer().notNull().default(0),
    status: integer(),
    createdAt: created(),
    updatedAt: created(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.appId, t.id] }),
    ref(t),
    uniqueIndex("studio_event_slot").on(t.orgId, t.appId, t.eventKey),
    index("studio_delivery_due").on(t.state, t.due),
  ],
);

// Host actions are approved by a person in Chat for one exact installed version and request.
// A draft or business token cannot approve an embedded request.
export const studioConnections = pgTable(
  "studio_connections",
  {
    ...key(),
    actorId: text().notNull(),
    revision: integer().notNull(),
    allowed: jsonb().$type<string[]>().notNull(),
    updatedAt: created(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.appId] }), ref(t)],
);
