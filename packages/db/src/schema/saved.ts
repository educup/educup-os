import { sql } from "drizzle-orm";
import { check, foreignKey, index, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { channels } from "./chat";
import { organizations } from "./tenancy";

/**
 * The messages a person keeps for themselves (ADR 0332): saved to come back to, to be reminded of, or both. Theirs
 * alone: nobody else reads that it is here, whoever wrote the message included. It holds no words of the message: they
 * are read each time, as that person may read them then.
 */
export const savedMessages = pgTable(
  "saved_messages",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    channelId: uuid().notNull(),
    /** No foreign key, as `messages` is partitioned: deleting the message deletes this. */
    messageId: uuid().notNull(),
    /** In "Saved" since then; null: here only for its reminder. */
    savedAt: timestamp({ withTimezone: true }),
    /** When to tell them of it; null: no reminder waits. */
    remindAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.userId, t.messageId] }),
    check("saved_messages_kept_for", sql`${t.savedAt} is not null or ${t.remindAt} is not null`),
    foreignKey({ columns: [t.orgId, t.channelId], foreignColumns: [channels.orgId, channels.id] }).onDelete("cascade"),
    index().on(t.orgId, t.channelId),
    // Deleting a message finds its rows.
    index("saved_messages_message").on(t.orgId, t.messageId),
    // The reminders whose time came (worker).
    index("saved_messages_due").on(t.remindAt).where(sql`${t.remindAt} is not null`),
  ],
);
