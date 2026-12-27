import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { users } from "./auth";
import { organizations } from "./tenancy";

const now = () => timestamp({ withTimezone: true }).notNull().defaultNow();
const time = () => timestamp({ withTimezone: true });
const id = () => uuid().primaryKey().defaultRandom();
const org = () =>
  uuid()
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" });
/** Personal sources never change scope when a person leaves. A workspace source has no personal
 * owner. Disconnecting ends access and keeps bounded revision history for audit and recovery. */
export const configurationSources = pgTable(
  "configuration_sources",
  {
    id: id(),
    orgId: org(),
    ownerUserId: text().references(() => users.id, { onDelete: "cascade" }),
    createdByUserId: text().references(() => users.id, { onDelete: "set null" }),
    name: text().notNull(),
    scope: text().$type<"personal" | "workspace">().notNull(),
    kind: text().$type<"push" | "copy">().notNull().default("push"),
    revision: integer().notNull().default(0),
    enabled: boolean().notNull().default(true),
    policy: jsonb().notNull().default({}),
    tokenHash: text(),
    tokenVersion: integer().notNull().default(0),
    tokenScopes: text().array().notNull().default(sql`'{}'::text[]`),
    tokenExpiresAt: time(),
    tokenIssuerId: text().references(() => users.id, { onDelete: "set null" }),
    lastSyncAt: time(),
    disconnectedAt: time(),
    createdAt: now(),
    updatedAt: now(),
  },
  (t) => [
    unique().on(t.orgId, t.id),
    index().on(t.orgId, t.ownerUserId),
    uniqueIndex("configuration_source_credential").on(t.tokenHash).where(sql`${t.tokenHash} is not null`),
    check(
      "configuration_source_scope",
      sql`(${t.scope}='personal' and ${t.ownerUserId} is not null) or (${t.scope}='workspace' and ${t.ownerUserId} is null)`,
    ),
  ],
);

const parent = () => ({ orgId: uuid().notNull(), sourceId: uuid().notNull() });
const sourceKey = (t: { orgId: AnyPgColumn; sourceId: AnyPgColumn }) =>
  foreignKey({
    columns: [t.orgId, t.sourceId],
    foreignColumns: [configurationSources.orgId, configurationSources.id],
  }).onDelete("cascade");

/** The only copy of a package is in the org's configured object store. Uncommitted uploads expire.
 * Object names are private and scoped by source even when two people upload identical bytes. */
export const configurationObjects = pgTable(
  "configuration_objects",
  {
    ...parent(),
    digest: text().notNull(),
    bytes: integer().notNull(),
    storageConfigId: uuid(),
    blobKey: text().notNull(),
    metadata: jsonb().notNull(),
    expiresAt: time(),
    createdAt: now(),
  },
  (t) => [primaryKey({ columns: [t.sourceId, t.digest] }), sourceKey(t), index().on(t.expiresAt)],
);

/** The publisher can create a plan but cannot set its reviewer or any activation settings. */
export const configurationPlans = pgTable(
  "configuration_plans",
  {
    id: id(),
    ...parent(),
    baseRevision: integer().notNull(),
    tokenVersion: integer().notNull(),
    manifestDigest: text().notNull(),
    manifest: jsonb().notNull(),
    preview: jsonb().notNull(),
    approvedBy: text().references(() => users.id, { onDelete: "set null" }),
    approvedAt: time(),
    idempotencyHash: text(),
    appliedRevision: integer(),
    expiresAt: time().notNull(),
    createdAt: now(),
  },
  (t) => [
    sourceKey(t),
    index().on(t.sourceId, t.createdAt),
    index().on(t.expiresAt),
    uniqueIndex("configuration_plan_retry")
      .on(t.sourceId, t.idempotencyHash)
      .where(sql`${t.idempotencyHash} is not null`),
  ],
);

export const configurationResources = pgTable(
  "configuration_resources",
  {
    id: id(),
    ...parent(),
    kind: text().$type<"skill" | "instructions" | "mcp-server">().notNull(),
    externalId: text().notNull(),
    name: text().notNull(),
    description: text(),
    version: integer().notNull(),
    contentHash: text().notNull(),
    digest: text(),
    spec: jsonb().notNull(),
    requirements: jsonb().notNull(),
    retiredAt: time(),
    createdAt: now(),
    updatedAt: now(),
  },
  (t) => [
    sourceKey(t),
    unique().on(t.sourceId, t.kind, t.externalId),
    index().on(t.orgId, t.sourceId, t.retiredAt),
    index().on(t.orgId, t.kind, t.name),
  ],
);

/** Revisions store the catalog, never credentials, escalation decisions or grants. */
export const configurationRevisions = pgTable(
  "configuration_revisions",
  {
    ...parent(),
    revision: integer().notNull(),
    label: text().notNull(),
    digest: text().notNull(),
    resources: jsonb().notNull(),
    summary: jsonb().notNull(),
    actorId: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: now(),
  },
  (t) => [sourceKey(t), primaryKey({ columns: [t.sourceId, t.revision] }), index().on(t.orgId, t.createdAt)],
);

/** Inheritance, explicit opt-outs and connector selections are managed only through the app.
 * Keyed by immutable internal resource id. A content review never creates a binding. */
export const configurationBindings = pgTable(
  "configuration_bindings",
  {
    ...parent(),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    preferences: jsonb().notNull(),
    updatedAt: now(),
  },
  (t) => [sourceKey(t), primaryKey({ columns: [t.sourceId, t.agentId, t.userId] }), index().on(t.orgId, t.agentId)],
);
