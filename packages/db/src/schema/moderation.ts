import { index, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { organizations } from "./tenancy";

const tenant = () =>
  uuid()
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" });
const person = () =>
  text()
    .notNull()
    .references(() => users.id, { onDelete: "cascade" });
const created = () => timestamp({ withTimezone: true }).notNull().defaultNow();

export const moderationBlocks = pgTable(
  "moderation_blocks",
  {
    orgId: tenant(),
    blockerId: person(),
    blockedId: person(),
    createdAt: created(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.blockerId, t.blockedId] })],
);

export const moderationSuspensions = pgTable(
  "moderation_suspensions",
  {
    orgId: tenant(),
    userId: person(),
    createdAt: created(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId] })],
);

// Only pending reports. Never copy message bodies or attachments into the queue.
export const moderationReports = pgTable(
  "moderation_reports",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: tenant(),
    reporterId: person(),
    userId: text().references(() => users.id, { onDelete: "set null" }),
    messageId: uuid(),
    reason: text().notNull(),
    createdAt: created(),
  },
  (t) => [index("moderation_queue_idx").on(t.orgId, t.createdAt)],
);
