import { boolean, foreignKey, index, integer, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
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
    cursor: text(),
    generation: integer().notNull().default(0),
    complete: boolean().notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.connectionId] })],
);

export const supportOperators = pgTable(
  "support_operators",
  { ...scope(), queueIds: text().array().notNull(), userId: text().notNull() },
  (t) => [
    primaryKey({ columns: [t.orgId, t.connectionId, t.userId] }),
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
