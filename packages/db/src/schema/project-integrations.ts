import { integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { organizations } from "./tenancy";
import { issueProjects, issues } from "./work";

const scope = () => ({
  orgId: uuid()
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  provider: text().notNull(),
  connectionId: text().notNull(),
});
export const projectIntegrations = pgTable(
  "project_integrations",
  {
    ...scope(),
    projectId: uuid()
      .notNull()
      .references(() => issueProjects.id, { onDelete: "cascade" }),
    remoteProject: text().notNull(),
    mode: text().notNull(),
    state: text().notNull().default("paused"),
    version: integer().notNull().default(1),
    settings: jsonb().notNull(),
    cursor: text(),
    lease: uuid(),
    leaseUntil: timestamp({ withTimezone: true }),
    nextSync: timestamp({ withTimezone: true }),
    failures: integer().notNull().default(0),
    lastSuccess: timestamp({ withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.provider, t.connectionId, t.projectId] }),
    unique().on(t.orgId, t.provider, t.connectionId, t.remoteProject),
  ],
);
export const taskExternalLinks = pgTable(
  "task_external_links",
  {
    ...scope(),
    taskId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    resourceId: text().notNull(),
    destination: text(),
    base: jsonb().notNull(),
    revision: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.provider, t.connectionId, t.resourceId] }), unique().on(t.orgId, t.taskId)],
);
export const projectItemLinks = pgTable(
  "project_item_links",
  {
    ...scope(),
    remoteProject: text().notNull(),
    itemId: text().notNull(),
    resourceId: text().notNull(),
    fields: jsonb().notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.provider, t.connectionId, t.remoteProject, t.itemId] })],
);
export const projectSyncEvents = pgTable(
  "project_sync_events",
  {
    ...scope(),
    delivery: text().notNull(),
    resourceId: text().notNull(),
    actorId: text().notNull(),
    origin: text().notNull(),
    conflict: jsonb(),
    checkpoint: text().notNull(),
    attempts: integer().notNull().default(0),
    retryAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.provider, t.connectionId, t.delivery] })],
);

// Reserve before the GitHub call. An ambiguous transport failure must not create a second board.
export const githubProjectCreations = pgTable("github_project_creations", {
  ...scope(),
  projectId: uuid()
    .primaryKey()
    .references(() => issueProjects.id, { onDelete: "cascade" }),
  actorId: text().notNull(),
  title: text().notNull(),
  visibility: text().notNull(),
  remoteId: text(),
  number: integer(),
  ready: integer().notNull().default(0),
});
