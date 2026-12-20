import { boolean, foreignKey, index, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { accounts } from "./auth";
import { organizationMembers, organizations } from "./tenancy";

export const githubPreviewSettings = pgTable("github_preview_settings", {
  orgId: uuid()
    .primaryKey()
    .references(() => organizations.id, { onDelete: "cascade" }),
  enabled: boolean().notNull().default(true),
  privateEnabled: boolean().notNull().default(true),
  privateSyncEnabled: boolean().notNull().default(true),
  privateAgentsEnabled: boolean().notNull().default(false),
});

export const githubPreviewPreferences = pgTable(
  "github_preview_preferences",
  {
    orgId: uuid().notNull(),
    userId: text().notNull(),
    mode: text().$type<"auto" | "compact" | "off">().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.userId] }),
    foreignKey({
      columns: [t.orgId, t.userId],
      foreignColumns: [organizationMembers.orgId, organizationMembers.userId],
    }).onDelete("cascade"),
  ],
);

/** Short-lived, sealed user-to-server tokens. Removing membership or unlinking the account revokes all associated reads. */
export const githubPreviewGrants = pgTable(
  "github_preview_grants",
  {
    orgId: uuid().notNull(),
    userId: text().notNull(),
    accountId: text()
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    version: uuid().notNull(),
    identity: text().notNull(),
    account: text().notNull(),
    app: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    sealed: jsonb().$type<{ ciphertext: string; wrappedDataKey: string; kekId: string }>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.userId] }),
    foreignKey({
      columns: [t.orgId, t.userId],
      foreignColumns: [organizationMembers.orgId, organizationMembers.userId],
    }).onDelete("cascade"),
    index().on(t.expiresAt),
    index().on(t.accountId),
  ],
);
