import { sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  bigint,
  boolean,
  date,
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
import { supportAccounts } from "./support-inbox";
import { organizationMembers, organizations } from "./tenancy";

const time = () => timestamp({ withTimezone: true });
const now = () => time().notNull().defaultNow();
const account = () => ({ orgId: uuid().notNull(), connectionId: uuid().notNull() });
const parent = (t: { orgId: AnyPgColumn; connectionId: AnyPgColumn }) =>
  foreignKey({
    columns: [t.orgId, t.connectionId],
    foreignColumns: [supportAccounts.orgId, supportAccounts.connectionId],
  }).onDelete("cascade");
const owner = (t: { orgId: AnyPgColumn; userId: AnyPgColumn }) =>
  foreignKey({
    columns: [t.orgId, t.userId],
    foreignColumns: [organizationMembers.orgId, organizationMembers.userId],
  }).onDelete("cascade");

/** An installation is a REST authorization independent of the MCP connector. It only starts
 * receiving events after the permission and history previews have been confirmed. */
export const supportInstallations = pgTable(
  "support_installations",
  {
    ...account(),
    appId: text().notNull(),
    label: text().notNull(),
    region: text().notNull(),
    installedBy: text().notNull(),
    revision: integer().notNull().default(1),
    settings: jsonb().notNull().default({}),
    directory: jsonb().notNull().default({}),
    startedAt: time(),
    lastSuccess: time(),
    nextAttempt: time(),
    failures: integer().notNull().default(0),
    lease: uuid(),
    leaseUntil: time(),
    errorCode: text(),
    retentionDays: integer().notNull().default(30),
    watermark: time(),
    windowEnd: time(),
    createdAt: now(),
    updatedAt: now(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.connectionId] }),
    parent(t),
    uniqueIndex("support_installation_workspace").on(t.orgId, t.region, t.appId),
    index("support_sync_due").on(t.nextAttempt, t.leaseUntil),
  ],
);
export const supportCredentials = pgTable(
  "support_credentials",
  {
    ...account(),
    userId: text().notNull(),
    kind: text().notNull(),
    senderId: text().notNull(),
    credential: jsonb().notNull(),
    updatedAt: now(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.connectionId, t.kind, t.userId] }), parent(t), owner(t)],
);
export const supportChallenges = pgTable(
  "support_challenges",
  {
    hash: text().primaryKey(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text().notNull(),
    purpose: text().notNull(),
    data: jsonb().notNull(),
    expiresAt: time().notNull(),
  },
  (t) => [owner(t), index("support_challenge_expiry").on(t.expiresAt)],
);

/** A webhook is a durable request to fetch an authoritative record. A receipt is unique
 * within the installation. Never store the webhook body or addresses in the receipt. */
export const supportReceipts = pgTable(
  "support_receipts",
  {
    ...account(),
    eventId: text().notNull(),
    subject: text().notNull(),
    externalId: text().notNull(),
    topic: text().notNull(),
    emittedAt: time().notNull(),
    receivedAt: now(),
    attempt: integer().notNull().default(0),
    dueAt: time().defaultNow(),
    state: text().notNull().default("queued"),
    errorCode: text(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.connectionId, t.eventId] }),
    parent(t),
    index("support_receipts_due").on(t.state, t.dueAt),
  ],
);

/** Provider identities remain distinct even when a ticket and conversation share the same
 * numeric id. Visibility of an associated object must be checked independently at read time. */
export const supportRecords = pgTable(
  "support_records",
  {
    ...account(),
    kind: text().notNull(),
    externalId: text().notNull(),
    data: jsonb().notNull(),
    search: text().notNull().default(""),
    // Null needs an initial detail read. Zero means the last page was indexed.
    searchPage: integer(),
    sourceVersion: text().notNull(),
    inspectAt: time(),
    updatedAt: time().notNull(),
    receivedAt: now(),
    expiresAt: time(),
    deleted: boolean().notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.connectionId, t.kind, t.externalId] }),
    parent(t),
    index("support_expiry").on(t.expiresAt),
  ],
);
/** Searchable transcripts live apart from queue summaries. Each bounded page is
 * replaced by a point read, and expires with its precise provider record. */
export const supportSearchPages = pgTable(
  "support_search_pages",
  {
    ...account(),
    kind: text().notNull(),
    externalId: text().notNull(),
    page: integer().notNull(),
    messages: text().notNull(),
    notes: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.connectionId, t.kind, t.externalId, t.page] }),
    foreignKey({
      columns: [t.orgId, t.connectionId, t.kind, t.externalId],
      foreignColumns: [
        supportRecords.orgId,
        supportRecords.connectionId,
        supportRecords.kind,
        supportRecords.externalId,
      ],
    }).onDelete("cascade"),
  ],
);

export const supportLinks = pgTable(
  "support_links",
  {
    ...account(),
    externalId: text().notNull(),
    kind: text().notNull(),
    targetId: text().notNull(),
    addedAt: now(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.connectionId, t.externalId, t.kind, t.targetId] }),
    parent(t),
    index("support_by_target").on(t.orgId, t.connectionId, t.kind, t.targetId),
  ],
);

/** Only local collaboration and preferences. The provider adapter has no reader for this table. */
export const supportWork = pgTable(
  "support_work",
  {
    ...account(),
    userId: text().notNull(),
    externalId: text().notNull(),
    kind: text().notNull(),
    key: text().notNull(),
    data: jsonb().notNull(),
    shared: boolean().notNull().default(false),
    createdAt: now(),
    updatedAt: now(),
    expiresAt: time(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.connectionId, t.userId, t.externalId, t.kind, t.key] }),
    parent(t),
    owner(t),
    index("support_by_case").on(t.orgId, t.connectionId, t.externalId, t.kind, t.createdAt),
    index("support_work_expiry").on(t.expiresAt),
    index("support_pending_suggestions")
      .on(t.createdAt)
      .where(sql`${t.kind}='suggestion' and ${t.data}->>'state'='queued'`),
  ],
);

/** Bodies are never queued for background resend. The digest and operation key bind a
 * reviewed request to the operator, target, version, delegated sender and channel. */
export const supportOperations = pgTable(
  "support_operations",
  {
    ...account(),
    id: uuid().notNull(),
    userId: text().notNull(),
    senderId: text().notNull(),
    externalId: text().notNull(),
    action: text().notNull(),
    fingerprint: text().notNull(),
    state: text().notNull(),
    observedVersion: integer().notNull(),
    providerId: text(),
    reason: text(),
    createdAt: now(),
    updatedAt: now(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.connectionId, t.id] }),
    parent(t),
    index("support_operation_case").on(t.orgId, t.connectionId, t.externalId, t.createdAt),
    index("support_operation_digest").on(t.orgId, t.connectionId, t.fingerprint),
  ],
);

export const supportPanels = pgTable(
  "support_panels",
  {
    ...account(),
    id: uuid().notNull().defaultRandom(),
    connectorId: uuid().notNull(),
    name: text().notNull(),
    revision: integer().notNull().default(1),
    configuration: jsonb().notNull(),
    enabled: boolean().notNull().default(false),
    updatedAt: now(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.connectionId, t.id] }),
    parent(t),
    uniqueIndex("support_placement").on(t.orgId, t.connectionId, t.name),
  ],
);

/** Daily totals survive disconnects and contain no messages or provider identifiers. */
export const supportDraftUsage = pgTable(
  "support_draft_usage",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    day: date().notNull(),
    calls: integer().notNull(),
    nanoUsd: bigint({ mode: "number" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.day] })],
);
