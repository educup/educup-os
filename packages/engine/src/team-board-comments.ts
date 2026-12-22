import type { PubSub } from "@agenteschat/adapters";
import { and, asc, type Database, eq, inArray, isNull, schema, sql } from "@agenteschat/db";
import { publishChannelEvent, publishMessageCreated } from "./events";
import type { GitHubAppAccess } from "./git/github-call";
import { type BoardComment, IssueRefused, type TeamGithub } from "./git/team-board-github";
import { eraseMessage } from "./message-deletion";
import { getMessage, insertMessageWithRuns, MAX_MESSAGE_LENGTH, messageView } from "./messages";
import { enqueueIndex } from "./search";
import { type GithubCommentMark, waitingComments } from "./task-comments";
import { ensureTaskConversation } from "./task-conversation";
import { TEAM_BOARD, type TeamBoardSettings, type TeamRepository } from "./team-board";
import { type BoardIssue, NO_COMMENTS } from "./team-board-merge";

const { taskExternalComments: comments, taskExternalLinks: links, issues, messages } = schema;
type Row = typeof comments.$inferSelect;
type Message = typeof messages.$inferSelect;

/** What a board's pass lends to its comments. */
export interface CommentPass {
  deps: { db: Database; access: GitHubAppAccess; pubsub: PubSub };
  row: { orgId: string; projectId: string; connectionId: string };
  s: TeamBoardSettings;
  gh: TeamGithub;
  /** GitHub account → person. */
  people: Map<string, string>;
  audience: string[];
  repositories: Map<string, TeamRepository>;
  held: () => Promise<void>;
  changed: Set<string>;
  counts: { failed: number };
}

const TRIES = 8;
const BATCH = 50;

const ofBoard = ({ row }: CommentPass) =>
  and(eq(comments.orgId, row.orgId), eq(comments.provider, TEAM_BOARD), eq(comments.connectionId, row.connectionId));
const rowOf = ({ orgId, messageId }: Pick<Row, "orgId" | "messageId">) =>
  and(eq(comments.orgId, orgId), eq(comments.messageId, messageId));

/** Ends every comment written from here: an answer that never came is looked for by it before asking again. */
const markOf = (messageId: string) => `<!-- agentes.chat:${messageId} -->`;
const MARK = /<!-- agentes\.chat:([0-9a-f-]{36}) -->\s*$/;

/** Its handle here and its login there, of each person GitHub is matched with. */
async function handlesOf({ deps, row, s, people }: CommentPass) {
  const members = schema.organizationMembers;
  const ids = [...people.values()];
  if (!ids.length) return [];
  const found = await deps.db
    .select({ id: members.userId, handle: members.handle })
    .from(members)
    .where(and(eq(members.orgId, row.orgId), inArray(members.userId, ids)));
  return found.flatMap((m) => {
    const login = s.people[m.id]?.login;
    return m.handle && login ? [{ handle: m.handle.toLowerCase(), login }] : [];
  });
}

/** Text outside code, where an `@` or a `#` means someone or something. */
const outsideCode = (text: string, change: (part: string) => string) =>
  text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, i) => (i % 2 ? part : change(part)))
    .join("");
const MENTION = /(^|[^\w`/@.])@([a-z\d][\w-]*)/gi;

/**
 * A message as GitHub shows it: who wrote it, their words, and the names of its files, which stay here. A person GitHub
 * knows is mentioned there; any other `@name` is only text, since it would call a stranger with that login. A task's
 * number is its issue's address, since `#12` is another thing there.
 */
export function commentBody(
  message: Pick<Message, "id" | "body" | "meta">,
  author: { name: string; login?: string },
  logins: ReadonlyMap<string, string>,
  tasks: ReadonlyMap<number, string>,
) {
  const words = outsideCode(message.body, (part) =>
    part
      .replace(MENTION, (_, before: string, name: string) => {
        const login = logins.get(name.toLowerCase());
        return login ? `${before}@${login}` : `${before}@\u200b${name}`;
      })
      .replace(/(^|[\s(])#(\d+)\b/g, (whole, before: string, n: string) => {
        const url = tasks.get(Number(n));
        return url ? `${before}${url}` : whole;
      }),
  );
  const name = author.name.replace(/[^\p{L}\p{N} .'’-]/gu, "").trim() || "?";
  const files = ((message.meta.artifacts as { title?: unknown }[] | undefined) ?? []).flatMap((f) =>
    typeof f?.title === "string" ? [`\`${f.title.replaceAll("`", "'")}\``] : [],
  );
  return [
    author.login ? `**[${name}](https://github.com/${author.login})**` : `**${name}**`,
    words.trim(),
    files.length ? `📎 ${files.join(", ")}` : "",
    markOf(message.id),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Characters nobody sees, but the one that joins the parts of an emoji. */
const HIDDEN = /(?![\n\t\u200d])[\p{Cc}\p{Cf}]/gu;

/** A comment as a message: no hidden text, a picture as its link, people by their handle here. */
export function commentWords(body: string, handles: ReadonlyMap<string, string>) {
  const words = body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<img\b[^>]*>/gi, (tag) => {
      const src = /\bsrc="(https:\/\/[^"\s]+)"/i.exec(tag)?.[1];
      const alt = /\balt="([^"]*)"/i.exec(tag)?.[1]?.replace(/[[\]]/g, "").trim();
      return src ? `[${alt || "image"}](${src})` : "";
    })
    .replace(HIDDEN, "");
  return outsideCode(words, (part) =>
    part.replace(MENTION, (whole, before: string, login: string) => {
      const handle = handles.get(login.toLowerCase());
      return handle ? `${before}@${handle}` : whole;
    }),
  )
    .trim()
    .slice(0, MAX_MESSAGE_LENGTH);
}

/** What was written here for GitHub and isn't there yet, oldest first. */
export async function sendComments(pass: CommentPass) {
  const { deps, row, s, gh } = pass;
  const { db } = deps;
  const waiting = await db
    .select({ row: comments, issue: links.resourceId, repository: links.destination })
    .from(comments)
    .innerJoin(
      links,
      and(
        eq(links.orgId, comments.orgId),
        eq(links.provider, comments.provider),
        eq(links.connectionId, comments.connectionId),
        eq(links.taskId, comments.taskId),
      ),
    )
    .innerJoin(issues, and(eq(issues.id, comments.taskId), eq(issues.projectId, row.projectId)))
    .where(and(ofBoard(pass), waitingComments, sql`(${comments.retryAt} is null or ${comments.retryAt} <= now())`))
    .orderBy(asc(comments.createdAt), asc(comments.messageId))
    .limit(BATCH);
  if (!waiting.length) return;
  const logins = new Map((await handlesOf(pass)).map((h) => [h.handle, h.login]));
  for (const { row: at, issue, repository } of waiting) {
    if (!repository || !pass.repositories.has(repository)) continue;
    await pass.held();
    try {
      const message = await getMessage(db, row.orgId, at.messageId);
      if (at.state === "delete" || !message || message.deletedAt) await takeBack(pass, at, issue);
      else {
        const [author] = await db
          .select({ name: schema.users.name })
          .from(schema.users)
          .where(eq(schema.users.id, message.authorUserId ?? ""));
        const body = commentBody(
          message,
          { name: author?.name ?? "", login: s.people[message.authorUserId ?? ""]?.login },
          logins,
          await namedTasks(pass, message.body),
        );
        const before = at.commentId ?? (at.state === "sending" ? await sentBefore(pass, issue, at.messageId) : null);
        await db.update(comments).set({ state: "sending" }).where(rowOf(at));
        const sent = before ? await gh.editComment(before, body) : await gh.addComment(issue, body);
        // Edited or deleted here meanwhile: the next pass takes that there.
        await db
          .update(comments)
          .set({
            commentId: sent.id,
            revision: sent.updatedAt,
            attempts: 0,
            state: sql`case when ${comments.state} = 'sending' then 'done' else ${comments.state} end`,
          })
          .where(rowOf(at));
        await mark(pass, message, { way: "out", url: sent.url });
      }
    } catch (error) {
      if (!(error instanceof IssueRefused)) throw error;
      const over = at.attempts + 1 >= TRIES;
      if (!over) pass.counts.failed++;
      await db
        .update(comments)
        .set({
          attempts: at.attempts + 1,
          retryAt: new Date(Date.now() + 60_000 * 2 ** Math.min(at.attempts, 6)),
          ...(over ? { state: "failed" as const } : {}),
        })
        .where(rowOf(at));
      const message = over && at.state !== "delete" ? await getMessage(db, row.orgId, at.messageId) : null;
      if (message && !message.deletedAt) await mark(pass, message, { way: "out", url: null, state: "failed" });
    }
  }
}

/** GitHub may have made it, though its answer never came. */
async function sentBefore({ gh }: CommentPass, issue: string, messageId: string) {
  const { comments: there } = await gh.comments(issue);
  return there.find((c) => c.author?.app && MARK.exec(c.body)?.[1] === messageId)?.id ?? null;
}

async function takeBack(pass: CommentPass, at: Row, issue: string) {
  const id =
    at.commentId ?? (at.attempts || at.state !== "queued" ? await sentBefore(pass, issue, at.messageId) : null);
  // Deleted there first is deleted.
  if (id)
    await pass.gh.deleteComment(id).catch((error) => {
      if (!(error instanceof IssueRefused)) throw error;
    });
  await pass.deps.db.update(comments).set({ state: "gone" }).where(rowOf(at));
}

async function namedTasks({ deps, row }: CommentPass, body: string) {
  const numbers = [...new Set([...body.matchAll(/#(\d{1,9})\b/g)].map((m) => Number(m[1])))].slice(0, 50);
  if (!numbers.length) return new Map<number, string>();
  const found = await deps.db
    .select({ number: issues.number, url: issues.githubUrl })
    .from(issues)
    .where(and(eq(issues.orgId, row.orgId), eq(issues.projectId, row.projectId), inArray(issues.number, numbers)));
  return new Map(found.flatMap((t) => (t.url ? [[t.number, t.url] as const] : [])));
}

/** Says on the message where its comment is. Its words, and when they were written, stay. */
async function mark({ deps }: CommentPass, message: Message, value: GithubCommentMark | null) {
  await deps.db
    .update(messages)
    .set({
      meta: value
        ? sql`${messages.meta} || ${JSON.stringify({ githubComment: value })}::jsonb`
        : sql`${messages.meta} - 'githubComment'`,
    })
    .where(and(eq(messages.orgId, message.orgId), eq(messages.id, message.id), isNull(messages.deletedAt)));
  await publishChannelEvent(deps.pubsub, { type: "message.revised", channelId: message.channelId });
}

/** The comments of one issue as GitHub has them now, when something changed since they were last read. */
export async function followComments(pass: CommentPass, issue: BoardIssue, taskId: string) {
  const { deps, row, gh } = pass;
  const { db } = deps;
  const link = and(
    eq(links.orgId, row.orgId),
    eq(links.provider, TEAM_BOARD),
    eq(links.connectionId, row.connectionId),
    eq(links.resourceId, issue.id),
  );
  const [read] = await db.select({ comments: links.comments }).from(links).where(link);
  if (!read || read.comments === issue.comments) return;
  if (issue.comments !== NO_COMMENTS || read.comments) {
    const { comments: there, complete } = await gh.comments(issue.id);
    const known = await db
      .select()
      .from(comments)
      .where(and(ofBoard(pass), eq(comments.taskId, taskId)));
    const byComment = new Map(known.flatMap((k) => (k.commentId ? [[k.commentId, k] as const] : [])));
    const byMessage = new Map(known.map((k) => [k.messageId, k]));
    const handles = new Map((await handlesOf(pass)).map((h) => [h.login.toLowerCase(), h.handle]));
    const unread: BoardComment[] = [];
    for (const comment of there) {
      // Ours, back from GitHub: it is already in the conversation.
      if (comment.author?.app && byMessage.has(MARK.exec(comment.body)?.[1] ?? "")) continue;
      const before = byComment.get(comment.id);
      if (!before) unread.push(comment);
      else if (before.origin === "remote" && before.state === "done" && before.revision !== comment.updatedAt)
        await revise(pass, before, comment, commentWords(comment.body, handles));
    }
    // What the issue had before it was ever read is history: it comes in at its own time and tells nobody.
    if (unread.length) await bring(pass, taskId, unread, handles, read.comments === null);
    const now = new Set(there.map((c) => c.id));
    const oldest = there[0]?.createdAt;
    for (const [id, k] of byComment) {
      if (now.has(id) || k.state !== "done") continue;
      if (!complete && !(oldest && k.revision && k.revision > oldest)) continue;
      await pass.held();
      const message = await getMessage(db, row.orgId, k.messageId);
      if (message && !message.deletedAt) {
        // Written here, it stays here: only what came from GitHub leaves with it.
        if (k.origin === "local") await mark(pass, message, null);
        else await eraseMessage({ db, pubsub: deps.pubsub }, message, { type: "system", id: null });
      }
      await db.update(comments).set({ state: "gone" }).where(rowOf(k));
    }
  }
  await db.update(links).set({ comments: issue.comments }).where(link);
}

async function bring(
  pass: CommentPass,
  taskId: string,
  found: BoardComment[],
  handles: ReadonlyMap<string, string>,
  history: boolean,
) {
  const { deps, row, people, audience } = pass;
  const { db } = deps;
  const { orgId, projectId, connectionId } = row;
  await pass.held();
  const [task] = await db.select({ talk: issues.conversationRootId }).from(issues).where(eq(issues.id, taskId));
  const { channelId, rootId } = await ensureTaskConversation(db, taskId);
  const named = [...new Set(handles.values())];
  for (const comment of found) {
    const body = commentWords(comment.body, handles);
    if (!body) continue;
    const at = new Date(comment.createdAt);
    const login = comment.author?.login ?? "ghost";
    const userId = comment.author?.id ? people.get(comment.author.id) : undefined;
    const bot = comment.author?.app === true;
    const meta = {
      // Whoever wrote it did so outside: it is read as anyone's words, and grants or teaches nothing (ADR 0250).
      readOutside: true,
      githubComment: { way: "in", url: comment.url, login, ...(bot ? { bot } : {}) } satisfies GithubCommentMark,
      ...(userId ? {} : { app: { id: projectId, name: "GitHub", color: "graphite", sender: login } }),
    };
    const shared = {
      orgId,
      channelId,
      threadId: rootId,
      body,
      meta,
    };
    const posted = await db.transaction(async (tx) => {
      const id = Bun.randomUUIDv7("hex", history ? at.getTime() : undefined);
      const [mine] = await tx
        .insert(comments)
        .values({
          orgId,
          provider: TEAM_BOARD,
          connectionId,
          messageId: id,
          taskId,
          commentId: comment.id,
          origin: "remote",
          state: "done",
          revision: comment.updatedAt,
        })
        .onConflictDoNothing()
        .returning();
      if (!mine) return null;
      if (history) {
        await tx.insert(messages).values({
          ...shared,
          id,
          createdAt: at,
          authorType: userId ? "person" : "app",
          authorUserId: userId ?? null,
          origin: userId ? "surface" : "integration",
        });
        await enqueueIndex(tx, { orgId, kind: "message", sourceId: id });
        return null;
      }
      // Nobody's request here: it starts no agent, answers no question and is routed to none.
      const { message } = await insertMessageWithRuns(
        tx,
        {
          ...shared,
          id,
          author: userId ? { type: "person", userId } : { type: "app", appId: projectId },
          origin: userId ? "surface" : "integration",
        },
        {
          startRuns: false,
          deliver: false,
          handled: true,
          mentions: { written: [], current: named.filter((h) => new RegExp(`@${h}(?![\\w-])`, "i").test(body)) },
        },
      );
      return message;
    });
    if (posted) await publishMessageCreated(deps.pubsub, messageView(posted));
    pass.changed.add(taskId);
  }
  // A conversation that begins with its history isn't unread for anyone.
  if (history && !task?.talk) {
    const readers = [...new Set([...audience, ...people.values()])];
    if (readers.length)
      await db
        .insert(schema.threadReads)
        .values(readers.map((userId) => ({ orgId, channelId, rootMessageId: rootId, userId })))
        .onConflictDoNothing();
  }
}

/** Its author changed their words on GitHub. */
async function revise(pass: CommentPass, before: Row, comment: BoardComment, body: string) {
  const { deps, row } = pass;
  await pass.held();
  const channelId = await deps.db.transaction(async (tx) => {
    await tx.update(comments).set({ revision: comment.updatedAt }).where(rowOf(before));
    const where = and(eq(messages.orgId, row.orgId), eq(messages.id, before.messageId), isNull(messages.deletedAt));
    const [now] = await tx.select({ body: messages.body }).from(messages).where(where).for("update");
    if (!body || !now || now.body === body) return null;
    const [saved] = await tx
      .update(messages)
      .set({ body, editedAt: new Date() })
      .where(where)
      .returning({ channelId: messages.channelId });
    await enqueueIndex(tx, { orgId: row.orgId, kind: "message", sourceId: before.messageId });
    return saved?.channelId ?? null;
  });
  if (channelId) await publishChannelEvent(deps.pubsub, { type: "message.revised", channelId });
}
