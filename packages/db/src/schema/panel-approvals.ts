import { foreignKey, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { organizationMembers, organizations } from "./tenancy";

// No payload or destination is kept. Reviewers and consumers must present the same canonical action.
export const panelApprovals = pgTable(
  "panel_approvals",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    id: uuid().notNull(),
    operatorId: text().notNull(),
    assistantId: uuid(),
    reviewerId: text(),
    digest: text().notNull(),
    state: text().$type<"requested" | "approved" | "claimed" | "cancelled">().notNull().default("requested"),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp({ withTimezone: true }),
    claimedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.id] }),
    foreignKey({
      columns: [t.orgId, t.operatorId],
      foreignColumns: [organizationMembers.orgId, organizationMembers.userId],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.orgId, t.reviewerId],
      foreignColumns: [organizationMembers.orgId, organizationMembers.userId],
    }).onDelete("cascade"),
    foreignKey({ columns: [t.orgId, t.assistantId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
  ],
);
