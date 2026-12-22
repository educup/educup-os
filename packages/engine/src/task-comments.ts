import { and, type Database, type Executor, eq, inArray, schema, sql } from "@agenteschat/db";
import { ForbiddenError, ValidationError } from "./errors";
import { can, getMembership } from "./organizations";
import {
  issueRequestKey,
  type PublishRequest,
  RUNNING,
  requireBoardReader,
  TEAM_BOARD,
  type TeamBoard,
  type TeamRepository,
  teamBoardOf,
  wakeTeamBoard,
} from "./team-board";

/**
 * The messages of a task's conversation that are comments of its GitHub issue too (ADR 0328). This file is what the
 * chat asks: whether a message may go there, and what a change to one means. `team-board-comments.ts` talks to GitHub.
 */

const { taskExternalComments: comments, taskExternalLinks: links, projectSyncEvents: events, issues } = schema;

/**
 * `meta.githubComment`, written by the server alone. `in`: it came from GitHub. `out`: whoever wrote it here chose to
 * send it there too; without `state` it is there.
 */
export interface GithubCommentMark {
  way: "in" | "out";
  url: string | null;
  /** Who wrote it on GitHub. */
  login?: string;
  /** A bot's: it tells nobody. */
  bot?: boolean;
  state?: "sending" | "failed";
}
export function githubCommentOf(meta: Record<string, unknown> | null | undefined): GithubCommentMark | null {
  const mark = meta?.githubComment as Partial<GithubCommentMark> | undefined;
  return mark?.way === "in" || mark?.way === "out" ? (mark as GithubCommentMark) : null;
}

export interface CommentPlace {
  taskId: string;
  board: TeamBoard;
  repository: TeamRepository;
}

/** Where a message of this conversation would be a comment: its task's issue, made or on its way, on a running board. */
async function commentPlace(db: Database, orgId: string, channelId: string): Promise<CommentPlace | null> {
  const [task] = await db
    .select({ id: issues.id, projectId: issues.projectId })
    .from(issues)
    .where(and(eq(issues.orgId, orgId), eq(issues.conversationChannelId, channelId)));
  if (!task) return null;
  const board = await teamBoardOf(db, orgId, task.projectId);
  if (board?.state !== RUNNING) return null;
  const ours = { provider: TEAM_BOARD, connectionId: board.connectionId };
  const [link] = await db
    .select({ repository: links.destination })
    .from(links)
    .where(
      and(
        eq(links.orgId, orgId),
        eq(links.taskId, task.id),
        eq(links.provider, ours.provider),
        eq(links.connectionId, ours.connectionId),
      ),
    );
  const [asked] = link
    ? []
    : await db
        .select({ request: events.conflict })
        .from(events)
        .where(
          and(
            eq(events.orgId, orgId),
            eq(events.provider, ours.provider),
            eq(events.connectionId, ours.connectionId),
            eq(events.delivery, issueRequestKey(task.id)),
          ),
        );
  const id = link?.repository ?? (asked?.request as PublishRequest | undefined)?.repository;
  const repository = board.settings.repositories.find((r) => r.id === id);
  return repository ? { taskId: task.id, board, repository } : null;
}

/** What the composer of a task's conversation offers this person: null, nothing. */
export async function commentOffer(db: Database, orgId: string, userId: string, channelId: string) {
  const place = await commentPlace(db, orgId, channelId);
  if (!place) return null;
  const membership = await getMembership(db, userId, orgId);
  if (!can(membership, "post") || !(place.board.audience.includes(userId) || can(membership, "administrator")))
    return null;
  return { repository: place.repository.name, public: !place.repository.private };
}

/** Checked before the message is written: a public repository is never reached by someone who wasn't told it is one. */
export async function requireCommentPlace(
  db: Database,
  orgId: string,
  userId: string,
  channelId: string,
  confirmPublic: boolean | undefined,
) {
  const place = await commentPlace(db, orgId, channelId);
  if (!place) throw new ForbiddenError("This conversation has no issue on GitHub", "issue.comment_unavailable");
  await requireBoardReader(db, orgId, userId, place.board);
  if (!place.repository.private && !confirmPublic)
    throw new ValidationError(
      "That repository is public: anyone can read its comments. Confirm it first",
      "issue.board_public",
    );
  return place;
}

/** Queued with the message, in its transaction. */
export async function queueComment(tx: Executor, orgId: string, place: CommentPlace, messageId: string) {
  await tx.insert(comments).values({
    orgId,
    provider: TEAM_BOARD,
    connectionId: place.board.connectionId,
    messageId,
    taskId: place.taskId,
    origin: "local",
    state: "queued",
  });
  await wakeTeamBoard(tx, orgId, place.board.projectId);
}

/**
 * A message was edited or deleted here. One sent from here changes on GitHub too. One that came from GitHub stays
 * there, and doesn't come back.
 */
export async function commentChanged(tx: Executor, orgId: string, messageId: string, change: "edited" | "deleted") {
  const [row] = await tx
    .update(comments)
    .set({
      state:
        change === "edited"
          ? sql`case when ${comments.origin} = 'local' and ${comments.state} <> 'gone' then 'queued' else ${comments.state} end`
          : sql`case when ${comments.origin} = 'local' and ${comments.state} <> 'gone' then 'delete' else 'gone' end`,
      attempts: 0,
      retryAt: null,
    })
    .where(and(eq(comments.orgId, orgId), eq(comments.messageId, messageId)))
    .returning();
  if (row?.origin !== "local" || row.state === "gone") return;
  const [task] = await tx.select({ projectId: issues.projectId }).from(issues).where(eq(issues.id, row.taskId));
  await wakeTeamBoard(tx, orgId, task?.projectId ?? null);
}

export const waitingComments = inArray(comments.state, ["queued", "sending", "delete"]);
