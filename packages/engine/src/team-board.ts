import { and, type Database, type Executor, eq, inArray, isNull, or, schema, sql } from "@agenteschat/db";
import { ForbiddenError, ValidationError } from "./errors";
import type { IssuePriority } from "./issues";
import { can, getMembership, type Membership } from "./organizations";

/**
 * A GitHub Project whose issues are native tasks of one Tasks project, shared with named roles and people (ADR 0325).
 * This file is what the tasks themselves ask about it (who sees a task there, which repository a new one goes to); the
 * passes that read and write GitHub are in `team-board-sync.ts`.
 */
export const TEAM_BOARD = "github-team";
/** A connection that runs, as `project_integrations.state` says it (a workspace's own standing is `standing.ts`'s). */
export const RUNNING = "active";

const { projectIntegrations: configs, projectSyncEvents: events, taskExternalLinks: links } = schema;

export interface TeamRepository {
  id: string;
  /** `owner/name`. */
  name: string;
  private: boolean;
}

export interface TeamBoardSettings {
  /** The project's number in its organization. */
  number: number;
  /** The administrator who connected it: the passes run while they may still manage connections. */
  actorId: string;
  audience: { roleIds: string[]; userIds: string[] };
  repositories: TeamRepository[];
  /** Where a task that names no repository goes. */
  defaultRepository: string;
  /**
   * The Status field. `options`: the board column of each option. `empty`: the column of a card with no status.
   * `notPlanned`: the column of an issue closed as not planned, whatever its status says.
   */
  status: { id: string; options: Record<string, string>; empty: string; notPlanned: string };
  /** The Priority field. `options`: what each priority is written as. `aliases`: other options and what they read as. */
  priority?: { id: string; options: Record<IssuePriority, string>; aliases: Record<string, IssuePriority> };
  /** The iteration field the tasks' sprints are. A new issue joins the current one, except from the columns in `skip`. */
  sprint?: { id: string; skip: string[] };
  /** The GitHub account of each person: assignees of anyone else stay as GitHub has them. */
  people: Record<string, { id: string; login: string }>;
}

export interface TeamBoard {
  projectId: string;
  connectionId: string;
  state: string;
  settings: TeamBoardSettings;
  /** Who sees its tasks now, besides administrators. */
  audience: string[];
}

/** The people a board is shared with now: who holds one of its roles, and the ones it names. */
export async function teamAudience(db: Executor, orgId: string, { roleIds, userIds }: TeamBoardSettings["audience"]) {
  const members = schema.organizationMembers;
  const held = schema.organizationMemberRoles;
  const rows = await db
    .selectDistinct({ id: members.userId })
    .from(members)
    .leftJoin(held, and(eq(held.orgId, members.orgId), eq(held.userId, members.userId)))
    .where(
      and(
        eq(members.orgId, orgId),
        or(
          roleIds.length ? inArray(held.roleId, roleIds) : undefined,
          userIds.length ? inArray(members.userId, userIds) : undefined,
          sql`false`,
        ),
      ),
    );
  return rows.map((r) => r.id).sort();
}

/** The projects this person doesn't see: shared from GitHub with other people. An administrator sees every one. */
export async function hiddenBoards(db: Executor, membership: Membership, orgId: string, userId: string) {
  const hidden = new Set<string>();
  if (can(membership, "administrator")) return hidden;
  const boards = await db
    .select({ projectId: configs.projectId, settings: configs.settings })
    .from(configs)
    .where(and(eq(configs.orgId, orgId), eq(configs.provider, TEAM_BOARD)));
  for (const b of boards)
    if (!(await teamAudience(db, orgId, (b.settings as TeamBoardSettings).audience)).includes(userId))
      hidden.add(b.projectId);
  return hidden;
}

/** The board a Tasks project is connected to, active or paused, or null. */
export async function teamBoardOf(db: Executor, orgId: string, projectId: string | null): Promise<TeamBoard | null> {
  if (!projectId) return null;
  const [row] = await db
    .select()
    .from(configs)
    .where(and(eq(configs.orgId, orgId), eq(configs.provider, TEAM_BOARD), eq(configs.projectId, projectId)));
  if (!row) return null;
  const settings = row.settings as TeamBoardSettings;
  return {
    projectId,
    connectionId: row.connectionId,
    state: row.state,
    settings,
    audience: await teamAudience(db, orgId, settings.audience),
  };
}

/** Whether a person may put a task on this board: who it is shared with, and administrators, who see every task. */
export async function requireBoardReader(db: Database, orgId: string, userId: string, board: TeamBoard) {
  const membership = await getMembership(db, userId, orgId);
  if (!membership || !can(membership, "post") || !(board.audience.includes(userId) || can(membership, "administrator")))
    throw new ForbiddenError("This project is shared with other people", "issue.board_forbidden");
}

/** The repository a new task's issue goes to. A public one is never a default nobody saw: whoever picks it says so. */
export function boardRepository(board: TeamBoard, choice?: { id: string; confirmPublic?: boolean }) {
  const id = choice?.id ?? board.settings.defaultRepository;
  const repository = board.settings.repositories.find((r) => r.id === id);
  if (!repository) throw new ValidationError("That repository is not on this project", "issue.board_repository");
  if (!repository.private && !choice?.confirmPublic)
    throw new ValidationError(
      "That repository is public: anyone can read its issues. Confirm it first",
      "issue.board_public",
    );
  return repository;
}

/** The people and agents' own changes leave for GitHub with the next pass, a few seconds later. */
export async function wakeTeamBoard(tx: Executor, orgId: string, projectId: string | null, afterMs = 0) {
  if (!projectId) return;
  await tx
    .update(configs)
    .set({ nextSync: sql`now() + ${afterMs} * interval '1 millisecond'` })
    .where(
      and(
        eq(configs.orgId, orgId),
        eq(configs.provider, TEAM_BOARD),
        eq(configs.projectId, projectId),
        eq(configs.state, "active"),
        eq(configs.failures, 0),
      ),
    );
}

/** One issue per task, however many times it is asked for. */
export const issueRequestKey = (taskId: string) => `publish:${taskId}`;

/** How long a new task is left alone before its issue is made: the forms move it to its column right after. */
export const PUBLISH_AFTER_MS = 5000;

export interface PublishRequest {
  projectId: string;
  repository: string;
  /** When GitHub was asked to create the issue: an answer that never came is looked for from here on. */
  since?: string;
  /** Whoever made the task chose no sprint: its issue doesn't join the current one. */
  unplanned?: boolean;
}

/** Asks for a task's issue, in the transaction that makes the task. The next pass creates it. */
export async function requestIssue(
  tx: Executor,
  board: TeamBoard,
  task: { id: string; orgId: string },
  actorId: string,
  repository: TeamRepository,
  unplanned = false,
) {
  await tx
    .insert(events)
    .values({
      orgId: task.orgId,
      provider: TEAM_BOARD,
      connectionId: board.connectionId,
      delivery: issueRequestKey(task.id),
      resourceId: task.id,
      actorId,
      origin: "local",
      checkpoint: "queued",
      conflict: {
        projectId: board.projectId,
        repository: repository.id,
        ...(unplanned ? { unplanned } : {}),
      } satisfies PublishRequest,
    })
    .onConflictDoNothing();
  await wakeTeamBoard(tx, task.orgId, board.projectId, PUBLISH_AFTER_MS + 1000);
}

/** Whether a task already has its issue. */
export async function hasIssue(tx: Executor, orgId: string, taskId: string) {
  const [link] = await tx
    .select({ id: links.taskId })
    .from(links)
    .where(and(eq(links.orgId, orgId), eq(links.taskId, taskId)));
  return !!link;
}

/** The tasks of a project anyone in the workspace sees: connecting never narrows one behind its reader's back. */
export async function openTasksOf(db: Executor, orgId: string, projectId: string) {
  const { issues } = schema;
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(issues)
    .where(
      and(
        eq(issues.orgId, orgId),
        eq(issues.projectId, projectId),
        or(eq(issues.restricted, false), sql`${issues.channelId} is not null`),
      ),
    );
  return row?.n ?? 0;
}

export const activeProject = (orgId: string, projectId: string) =>
  and(
    eq(schema.issueProjects.orgId, orgId),
    eq(schema.issueProjects.id, projectId),
    isNull(schema.issueProjects.archivedAt),
  );
