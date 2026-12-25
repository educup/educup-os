import { and, asc, type Database, desc, eq, inArray, isNotNull, isNull, lte, schema, sql } from "@agenteschat/db";
import { readableChannelIds } from "./channels";
import { isConfidential } from "./confidential";
import { NotFoundError, ValidationError } from "./errors";
import { publishUserEvent } from "./events";
import { type PreviewMeta, previewMediaKind, previewMeta, readableBody } from "./message-preview";
import { getMessagesFor } from "./messages";
import { notifyMessageReminder, quotedBody } from "./notification-producers";
import { type NotificationDeps, notificationSnippet } from "./notifications";
import { requirePermission } from "./organizations";
import { visibleMessageSql } from "./personal-agents/activity";

const { channels, messages, savedMessages } = schema;

/**
 * Messages a person keeps for themselves (ADR 0332): any they may read, whoever it was for, saved to come back to, to be
 * reminded of at a time, or both. Only they know. What a message says is read each time with the access they have then:
 * one deleted, or in a conversation they no longer read, isn't shown and reminds of nothing.
 */

/** How many a person keeps in a workspace: their apps hold the whole list, to say on each message that it is there. */
export const MAX_SAVED = 1000;
export const SAVED_PAGE = 50;
/** How far ahead a reminder can be. */
const MAX_AHEAD_MS = 365 * 24 * 3600_000;
/** Reminders told in one pass of the worker; the rest wait for the next one. */
const DUE_BATCH = 200;

type Row = typeof savedMessages.$inferSelect;
type MessageRow = typeof messages.$inferSelect;

/** What the person did with one message; `saved` false and no `remindAt`: nothing, it is not kept. */
export interface KeptState {
  messageId: string;
  saved: boolean;
  remindAt: string | null;
}

export interface SavedMessageView extends KeptState {
  channelId: string;
  threadId: string | null;
  author: { type: "person" | "agent"; id: string | null };
  /** Its first words, as an inbox card quotes them; empty for a confidential one. */
  text: string;
  media?: "gif" | "sticker" | "voice";
  /** A body the server wrote, which the apps say in the reader's language. */
  meta?: PreviewMeta;
  /** When it was written. */
  createdAt: string;
  /** When it was saved, or its reminder set. */
  keptAt: string;
}

const stateOf = (r: Pick<Row, "messageId" | "savedAt" | "remindAt">): KeptState => ({
  messageId: r.messageId,
  saved: r.savedAt !== null,
  remindAt: r.remindAt?.toISOString() ?? null,
});

const nowOf = (deps: { now?: () => Date }) => deps.now?.() ?? new Date();

/** Of `ids`, the messages this person reads now, as they read them: not deleted, in a conversation they read. */
async function messagesTheyRead(db: Database, orgId: string, userId: string, ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, MessageRow>();
  const rows = await db
    .select({ id: messages.id, channelId: messages.channelId })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        inArray(messages.id, [...new Set(ids)]),
        isNull(messages.deletedAt),
        visibleMessageSql(userId),
      ),
    );
  const open = await readableChannelIds(
    db,
    orgId,
    userId,
    rows.map((r) => r.channelId),
  );
  const mine = rows.filter((r) => open.has(r.channelId)).map((r) => r.id);
  return mine.length ? getMessagesFor(db, orgId, mine, userId) : new Map<string, MessageRow>();
}

/** Saves a message, or lets it go (`saved`), and sets, moves or takes back its reminder (`remindAt`): what is given. */
export async function keepMessage(
  deps: NotificationDeps,
  userId: string,
  orgId: string,
  messageId: string,
  change: { saved?: boolean | undefined; remindAt?: Date | null | undefined },
): Promise<KeptState> {
  const { db } = deps;
  await requirePermission(db, userId, orgId, "read");
  const now = nowOf(deps);
  const at = change.remindAt;
  if (at) {
    if (Number.isNaN(at.getTime()) || at <= now)
      throw new ValidationError("That time has already passed.", "when.past");
    if (at.getTime() - now.getTime() > MAX_AHEAD_MS) throw new ValidationError("At most a year ahead", "when.too_far");
  }
  // Letting go of one always works, whatever became of the message.
  const message =
    change.saved || at ? (await messagesTheyRead(db, orgId, userId, [messageId])).get(messageId) : undefined;
  if ((change.saved || at) && !message) throw new NotFoundError("Message not found");
  const mine = and(eq(savedMessages.orgId, orgId), eq(savedMessages.userId, userId));
  const one = and(mine, eq(savedMessages.messageId, messageId));
  const state = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(savedMessages).where(one).for("update");
    const savedAt = change.saved === undefined ? (row?.savedAt ?? null) : change.saved ? (row?.savedAt ?? now) : null;
    const remindAt = at === undefined ? (row?.remindAt ?? null) : at;
    if (!savedAt && !remindAt) {
      if (row) await tx.delete(savedMessages).where(one);
      return { messageId, saved: false, remindAt: null };
    }
    const channelId = row?.channelId ?? message?.channelId;
    if (!channelId) return { messageId, saved: false, remindAt: null };
    if (!row) {
      const [held] = await tx.select({ n: sql<number>`count(*)::int` }).from(savedMessages).where(mine);
      if (Number(held?.n ?? 0) >= MAX_SAVED)
        throw new ValidationError(`At most ${MAX_SAVED} saved messages`, "saved_messages.full");
    }
    await tx
      .insert(savedMessages)
      .values({ orgId, userId, channelId, messageId, savedAt, remindAt, createdAt: now })
      .onConflictDoUpdate({
        target: [savedMessages.orgId, savedMessages.userId, savedMessages.messageId],
        set: { savedAt, remindAt },
      });
    return stateOf({ messageId, savedAt, remindAt });
  });
  await changed(deps, orgId, userId);
  return state;
}

/** Every message they keep, newest first: enough for an app to say on each one that it is saved or has a reminder. */
export async function keptStates(db: Database, userId: string, orgId: string): Promise<KeptState[]> {
  await requirePermission(db, userId, orgId, "read");
  const rows = await db
    .select()
    .from(savedMessages)
    .where(and(eq(savedMessages.orgId, orgId), eq(savedMessages.userId, userId)))
    .orderBy(desc(savedMessages.createdAt), desc(savedMessages.messageId))
    .limit(MAX_SAVED);
  return rows.map(stateOf);
}

const cursorOf = (r: Row) =>
  Buffer.from(JSON.stringify([r.createdAt.toISOString(), r.messageId])).toString("base64url");

function readCursor(cursor: string): [string, string] {
  try {
    const [at, id] = JSON.parse(Buffer.from(cursor, "base64url").toString()) as [unknown, unknown];
    if (Number.isNaN(Date.parse(String(at))) || typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw 0;
    return [new Date(String(at)).toISOString(), id];
  } catch {
    throw new ValidationError("Invalid cursor", "notifications.bad_cursor");
  }
}

/**
 * Of what is kept, the messages from one source, named as the inbox's own filter names it (`listNotifications`): in a
 * conversation (`channel:<id>`), in some thread (`threads`), or written by a person or an agent, any or one (`user:<id>`).
 */
function fromSource(orgId: string, source: string) {
  const [kind, id] = source.split(":");
  if (kind === "channel") return sql`${savedMessages.channelId}::text = ${id ?? ""}`;
  const mine =
    kind === "threads"
      ? isNotNull(messages.threadId)
      : kind === "user"
        ? and(eq(messages.authorType, "person"), id ? eq(messages.authorUserId, id) : undefined)
        : and(eq(messages.authorType, "agent"), id ? sql`${messages.authorAgentId}::text = ${id}` : undefined);
  return sql`exists (select 1 from ${messages} where ${messages.orgId} = ${orgId} and ${messages.id} = ${savedMessages.messageId} and ${mine})`;
}

/** "Saved": what they keep, the last kept first, with each message as they read it now; `scope`, from one source. */
export async function listSavedMessages(
  db: Database,
  userId: string,
  orgId: string,
  options: { cursor?: string | null | undefined; limit?: number | undefined; scope?: string | undefined } = {},
): Promise<{ items: SavedMessageView[]; nextCursor: string | null }> {
  await requirePermission(db, userId, orgId, "read");
  const limit = Math.max(1, Math.min(options.limit ?? SAVED_PAGE, 100));
  const after = options.cursor ? readCursor(options.cursor) : null;
  const rows = await db
    .select()
    .from(savedMessages)
    .where(
      and(
        eq(savedMessages.orgId, orgId),
        eq(savedMessages.userId, userId),
        options.scope ? fromSource(orgId, options.scope) : undefined,
        after
          ? sql`(${savedMessages.createdAt}, ${savedMessages.messageId}) < (${after[0]}::timestamptz, ${after[1]}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(savedMessages.createdAt), desc(savedMessages.messageId))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const said = await messagesTheyRead(
    db,
    orgId,
    userId,
    page.map((r) => r.messageId),
  );
  const items = await Promise.all(
    page.map(async (r): Promise<SavedMessageView | null> => {
      const m = said.get(r.messageId);
      if (!m) return null;
      const sealed = isConfidential(m.meta);
      const media = previewMediaKind(m.body, m.meta);
      const written = sealed ? null : previewMeta(m.meta);
      const person = m.authorType === "person";
      return {
        ...stateOf(r),
        channelId: m.channelId,
        threadId: m.threadId,
        author: { type: person ? "person" : "agent", id: person ? m.authorUserId : m.authorAgentId },
        text: sealed ? "" : notificationSnippet(readableBody(await quotedBody({ db }, orgId, m), m.meta)),
        ...(media ? { media } : {}),
        ...(written ? { meta: written } : {}),
        createdAt: m.createdAt.toISOString(),
        keptAt: r.createdAt.toISOString(),
      };
    }),
  );
  const last = page.at(-1);
  return {
    items: items.filter((i) => i !== null),
    nextCursor: rows.length > limit && last ? cursorOf(last) : null,
  };
}

/**
 * The reminders whose time came (worker): each told to who asked for it, then let go of. Told first, since a notice of
 * one time is written once however often it is asked: a server that stops in between tells it when it is back.
 */
export async function tellMessageReminders(deps: NotificationDeps): Promise<number> {
  const { db } = deps;
  const due = await db
    .select()
    .from(savedMessages)
    .where(and(isNotNull(savedMessages.remindAt), lte(savedMessages.remindAt, nowOf(deps))))
    .orderBy(asc(savedMessages.remindAt))
    .limit(DUE_BATCH);
  let told = 0;
  let failed: unknown;
  for (const row of due) {
    // One that fails keeps its time and is tried again next pass; the others don't wait for it.
    try {
      if (await tellOne(deps, row)) told++;
    } catch (error) {
      failed ??= error;
    }
  }
  if (failed) throw failed;
  return told;
}

async function tellOne(deps: NotificationDeps, row: Row): Promise<boolean> {
  const { db } = deps;
  if (!row.remindAt) return false;
  const message = (await messagesTheyRead(db, row.orgId, row.userId, [row.messageId])).get(row.messageId);
  const [channel] = message
    ? await db
        .select({ kind: channels.kind, name: channels.name })
        .from(channels)
        .where(and(eq(channels.orgId, row.orgId), eq(channels.id, message.channelId)))
    : [];
  if (message && channel) await notifyMessageReminder(deps, row.orgId, row.userId, message, channel, row.remindAt);
  // Moved to another time meanwhile: that one is still to come.
  const same = and(
    eq(savedMessages.orgId, row.orgId),
    eq(savedMessages.userId, row.userId),
    eq(savedMessages.messageId, row.messageId),
    eq(savedMessages.remindAt, row.remindAt),
  );
  if (row.savedAt)
    await db
      .update(savedMessages)
      .set({ remindAt: null })
      .where(and(same, isNotNull(savedMessages.savedAt)));
  else await db.delete(savedMessages).where(and(same, isNull(savedMessages.savedAt)));
  await changed(deps, row.orgId, row.userId);
  return Boolean(message && channel);
}

/** Their other tabs and devices read the list again; it says nothing of what changed. */
const changed = (deps: NotificationDeps, orgId: string, userId: string) =>
  publishUserEvent(deps.pubsub, orgId, userId, { type: "saved_messages.changed" });
