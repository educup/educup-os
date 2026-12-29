import {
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
import { organizationMembers, organizations } from "./tenancy";

const scope = () => ({
  orgId: uuid()
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  connectionId: uuid().notNull(),
});
const conversation = () => ({ ...scope(), externalId: text().notNull() });

export const supportAccounts = pgTable(
  "support_accounts",
  {
    ...scope(),
    provider: text().notNull(),
    enabled: boolean().notNull().default(false),
    restGrantAt: timestamp({ withTimezone: true }),
    replySlaMinutes: integer(),
    cursor: text(),
    generation: integer().notNull().default(0),
    complete: boolean().notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.connectionId] })],
);

export const supportOperators = pgTable(
  "support_operators",
  { ...scope(), providerAdminId: text(), queueIds: text().array().notNull(), userId: text().notNull() },
  (t) => [
    primaryKey({ columns: [t.orgId, t.connectionId, t.userId] }),
    uniqueIndex("support_admin").on(t.orgId, t.connectionId, t.providerAdminId),
    foreignKey({
      columns: [t.orgId, t.connectionId],
      foreignColumns: [supportAccounts.orgId, supportAccounts.connectionId],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.orgId, t.userId],
      foreignColumns: [organizationMembers.orgId, organizationMembers.userId],
    }).onDelete("cascade"),
  ],
);

export const supportConversations = pgTable(
  "support_conversations",
  {
    ...conversation(),
    state: text().notNull(),
    queueId: text().notNull(),
    assigneeId: text(),
    // Provider assignment and a local operator's ownership are independent.
    ownerId: text(),
    ownerSince: timestamp({ withTimezone: true }),
    serviceClock: jsonb(),
    resolutionDueAt: timestamp({ withTimezone: true }),
    resolutionSentAt: timestamp({ withTimezone: true }),
    waitingSince: timestamp({ withTimezone: true }),
    slaDueAt: timestamp({ withTimezone: true }),
    slaSentAt: timestamp({ withTimezone: true }),
    reconcileLive: boolean().notNull().default(false),
    reconcileToken: uuid(),
    title: text().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
    version: integer().notNull().default(1),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.connectionId, t.externalId] }),
    foreignKey({
      columns: [t.orgId, t.connectionId],
      foreignColumns: [supportAccounts.orgId, supportAccounts.connectionId],
    }).onDelete("cascade"),
    index("support_load").on(t.orgId, t.connectionId, t.ownerId, t.state),
    index("support_due").on(t.orgId, t.connectionId, t.slaDueAt),
    index("support_queue").on(t.orgId, t.connectionId, t.updatedAt, t.externalId),
  ],
);
export const supportEvents = pgTable(
  "support_events",
  { ...scope(), eventId: text().notNull(), receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow() },
  (t) => [
    primaryKey({ columns: [t.orgId, t.connectionId, t.eventId] }),
    foreignKey({
      columns: [t.orgId, t.connectionId],
      foreignColumns: [supportAccounts.orgId, supportAccounts.connectionId],
    }).onDelete("cascade"),
  ],
);
export const supportReads = pgTable(
  "support_reads",
  { ...conversation(), userId: text().notNull(), version: integer().notNull() },
  (t) => [
    primaryKey({ columns: [t.orgId, t.connectionId, t.externalId, t.userId] }),
    foreignKey({
      columns: [t.orgId, t.connectionId, t.userId],
      foreignColumns: [supportOperators.orgId, supportOperators.connectionId, supportOperators.userId],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.orgId, t.connectionId, t.externalId],
      foreignColumns: [supportConversations.orgId, supportConversations.connectionId, supportConversations.externalId],
    }).onDelete("cascade"),
  ],
);
