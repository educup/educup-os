import { foreignKey, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { organizations } from "./tenancy";

export const workspaceApps = pgTable(
  "workspace_apps",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    id: uuid().notNull().defaultRandom(),
    ownerId: text().notNull(),
    name: text().notNull(),
    category: text().notNull(),
    url: text().notNull(),
    audience: text().$type<"personal" | "workspace">().notNull(),
    archivedAt: timestamp({ withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.id] })],
);

export const workspaceAppEvents = pgTable(
  "workspace_app_events",
  {
    orgId: uuid().notNull(),
    appId: uuid().notNull(),
    actorId: text().notNull(),
    action: text().$type<"linked" | "archived">().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.appId, t.action] }),
    foreignKey({ columns: [t.orgId, t.appId], foreignColumns: [workspaceApps.orgId, workspaceApps.id] }).onDelete(
      "cascade",
    ),
  ],
);
