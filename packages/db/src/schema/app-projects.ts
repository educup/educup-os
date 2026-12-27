import { foreignKey, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { organizations, orgRoles } from "./tenancy";
export const appProjects = pgTable(
  "app_projects",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    id: uuid().defaultRandom().notNull(),
    ownerId: text().notNull(),
    name: text().notNull(),
    template: text().$type<"website" | "blank">().notNull(),
    editorRoleId: uuid().references(() => orgRoles.id, { onDelete: "set null" }),
    archivedAt: timestamp({ withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.id] })],
);

export const appDrafts = pgTable(
  "app_drafts",
  {
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    userId: text().notNull(),
    revision: integer().notNull().default(0),
    content: text().notNull(),
    checkpoints: jsonb().$type<{ revision: number; content: string }[]>().notNull().default([]),
    tokenHash: text().unique(),
    expiresAt: timestamp({ withTimezone: true }),
    updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.projectId, t.userId] }),
    foreignKey({ columns: [t.orgId, t.projectId], foreignColumns: [appProjects.orgId, appProjects.id] }).onDelete(
      "cascade",
    ),
  ],
);

export const appReleases = pgTable(
  "app_releases",
  {
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    sequence: integer().notNull(),
    actorId: text().notNull(),
    revision: integer().notNull(),
    base: integer().notNull(),
    state: text().$type<"queued" | "published" | "rollback" | "conflict" | "cancelled">().notNull(),
    target: integer(),
    commit: text().notNull(),
    digest: text().notNull(),
    archive: text(),
    bundle: text(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    decidedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.projectId, t.sequence] }),
    foreignKey({ columns: [t.orgId, t.projectId], foreignColumns: [appProjects.orgId, appProjects.id] }).onDelete(
      "cascade",
    ),
  ],
);
