import { createHash } from "node:crypto";
import { and, type Executor, eq, inArray, isNull, rowsOf, schema, sql } from "@agenteschat/db";
import { audienceSql } from "./audience";
import { recordAudit } from "./audit";
import { authorityOfRun, runPerson, UUID } from "./authority";
import { consultationOrigins } from "./consultations";
import { ConflictError, ForbiddenError } from "./errors";
import { checkGithubCall } from "./git/repos";
import type { IssueActor, IssuePatch, IssueStatus } from "./issues";
import { can, getMembership } from "./organizations";
import { channelMaySql, membersWhoMaySql } from "./permissions";
import { audienceOfAnchors } from "./personal-agents/reach";
import { workRefusal } from "./standing";
import {
  boardsMissingReaders,
  issueRequestKey,
  RUNNING,
  TEAM_BOARD,
  type TeamBoard,
  type TeamRepository,
  teamBoardOf,
} from "./team-board";
import { type TaskAction, taskDelegation } from "./team-board-policies";
import { freshGrantedKeys, isAllowed, toolAccess } from "./tools/scopes";

// ADR 0367. Only the server's run can supply the principal. Nothing in a tool argument, an agent's owner
// or a GitHub signature can substitute for a verified request.
const {
  agents,
  channels,
  organizations,
  agentRuns: runs,
  projectSyncEvents: events,
  taskExternalLinks: links,
} = schema;
type Agent = Omit<Extract<IssueActor, { type: "agent" }>, "type">;

/** Check the readers of the answer as well as the requester, before resolving names, listing
 * sprints, finding duplicates or reading a task. This only narrows ordinary task visibility. */
export async function hiddenAgentBoards(db: Executor, orgId: string, actor: Agent, projectId?: string) {
  const boards = schema.projectIntegrations;
  const rows = await db
    .select({ projectId: boards.projectId, settings: boards.settings })
    .from(boards)
    .where(
      and(
        eq(boards.orgId, orgId),
        eq(boards.provider, TEAM_BOARD),
        projectId ? eq(boards.projectId, projectId) : undefined,
      ),
    );
  if (!rows.length) return new Set<string>();
  const { runId, channelId } = actor;
  const origins = runId && UUID.test(runId) ? await consultationOrigins(db, orgId, runId) : [];
  const readers = new Set(await audienceOfAnchors(db, orgId, [channelId, ...origins]));
  const person = await runPerson(db, orgId, runId);
  if (person) readers.add(person);
  if (!readers.size) return new Set(rows.map((row) => row.projectId));
  const admins = new Set(
    rowsOf<{ user_id: string }>(await db.execute(membersWhoMaySql(sql`${orgId}::uuid`, "administrator"))).map(
      (r) => r.user_id,
    ),
  );
  return boardsMissingReaders(
    db,
    orgId,
    rows,
    [...readers].filter((id) => !admins.has(id)),
  );
}
type Task = typeof schema.issues.$inferSelect;
type Target = Pick<Task, "id" | "orgId" | "projectId" | "channelId" | "restricted" | "audienceUserIds">;
type Field =
  | "create"
  | "title"
  | "description"
  | "priority"
  | "criteria"
  | "labels"
  | "fields"
  | "dueDate"
  | "column"
  | "sprint"
  | "assignees"
  | `field:${string}`
  | `criterion:${string}`;
export type BoardChanges = Partial<Record<Field, TaskAction>>;

export function boardChanges(patch: IssuePatch, stage?: IssueStatus): BoardChanges {
  const parts: BoardChanges = {};
  for (const k of ["title", "description", "criteria", "priority", "labels", "fields", "dueDate"] as const)
    if (patch[k] !== undefined) parts[k] = "edit";
  if (patch.assignees !== undefined) parts.assignees = "assign";
  if (patch.sprintId !== undefined) parts.sprint = "sprint";
  if (stage) parts.column = stage === "done" || stage === "canceled" ? "close" : "status";
  return parts;
}

/** Forms often submit unchanged values. Only a real replacement supersedes the previous request. */
export function changedFields(before: Task, after: Task, assignees: boolean): BoardChanges {
  const parts: BoardChanges = {};
  for (const key of ["title", "description", "dueDate", "priority", "labels"] as const)
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) parts[key] = "edit";
  if (assignees) parts.assignees = "assign";
  if (before.sprintId !== after.sprintId) parts.sprint = "sprint";
  if (before.columnId !== after.columnId || before.status !== after.status)
    parts.column = after.status === "done" || after.status === "canceled" ? "close" : "status";
  for (const id of new Set([...Object.keys(before.fieldValues), ...Object.keys(after.fieldValues)]))
    if (before.fieldValues[id] !== after.fieldValues[id]) parts[`field:${id}`] = "edit";
  const old = new Map(before.criteria.map((c) => [c.id, c]));
  const next = new Map(after.criteria.map((c) => [c.id, c]));
  for (const id of new Set([...old.keys(), ...next.keys()])) {
    const from = old.get(id),
      to = next.get(id);
    if (from?.text !== to?.text || from?.done !== to?.done) parts[`criterion:${id}`] = "edit";
  }
  if ([...old.keys()].join() !== [...next.keys()].join()) parts.criteria = "edit";
  return parts;
}

export function boardDenied(): never {
  throw new ForbiddenError(
    "This connected task requires a permitted person, agent, project, private repository and action. Ask a project administrator to check access. Do not create or edit it separately on GitHub.",
    "issue.board_people_only",
  );
}

interface Grant {
  agentId: string;
  runId: string;
  channelId: string;
  personId: string;
  revision: string;
  repositoryId: string;
  repositoryName: string;
  projectId: string;
  tool: "create_issue" | "update_issue";
  changes: BoardChanges;
  revoked?: boolean;
  /** The account ids approved for newly assigned people. A remapping is a different request. */
  assignments: Record<string, string>;
}

type Scope = { orgId: string; connectionId: string; projectId: string };
const where = (s: Scope) =>
  and(eq(events.orgId, s.orgId), eq(events.connectionId, s.connectionId), eq(events.provider, TEAM_BOARD));
const delivery = (id: string) => `delegate:${id}`;
export interface PendingBoardChange {
  stamp: string;
  grants: Grant[];
}

async function principal(
  db: Executor,
  task: Target,
  actor: Agent,
  board: TeamBoard,
  repository: TeamRepository,
  changes: BoardChanges,
  tool: Grant["tool"],
  previous?: Grant,
) {
  const { orgId } = task;
  const { agentId, runId, channelId } = actor;
  if (
    !runId ||
    !UUID.test(runId) ||
    !repository.private ||
    board.state !== RUNNING ||
    task.projectId !== board.projectId ||
    !task.restricted ||
    task.channelId
  )
    boardDenied();
  const [run] = await db
    .select({
      id: runs.id,
      orgId: runs.orgId,
      triggerMessageId: runs.triggerMessageId,
      background: runs.background,
      status: runs.status,
    })
    .from(runs)
    .where(
      and(
        eq(runs.orgId, orgId),
        eq(runs.id, runId),
        eq(runs.channelId, channelId),
        eq(runs.agentId, agentId),
        isNull(runs.personalAudience),
      ),
    );
  if (
    !run ||
    run.background ||
    !run.triggerMessageId ||
    !(
      run.status === "running" ||
      run.status === "waiting_approval" ||
      (previous && (run.status === "done" || run.status === "waiting_input"))
    )
  )
    boardDenied();
  const source = await authorityOfRun(db, run);
  if (source.kind !== "person" || source.answerOnly || source.relayed || source.apart) boardDenied();
  const personId = source.personId;
  const member = await getMembership(db, personId, orgId, { fresh: true });
  if (
    !member ||
    workRefusal(member.standing) ||
    !can(member, "post") ||
    (!can(member, "administrator") && (!board.audience.includes(personId) || !task.audienceUserIds.includes(personId)))
  )
    boardDenied();
  const [active] = await db
    .select({ id: agents.id })
    .from(agents)
    .innerJoin(organizations, eq(organizations.id, agents.orgId))
    .innerJoin(channels, and(eq(channels.orgId, agents.orgId), eq(channels.id, channelId)))
    .where(
      and(
        eq(agents.orgId, orgId),
        eq(agents.id, agentId),
        isNull(agents.operatorHoldAt),
        isNull(agents.adminHoldAt),
        isNull(organizations.agentsPausedAt),
        isNull(channels.archivedAt),
        audienceSql("agents", sql`${personId}::text`, { channelId: sql`${channelId}::uuid` }),
        channelMaySql(orgId, channelId, personId, "post"),
      ),
    );
  if (!active) boardDenied();
  const policy = await taskDelegation(db, orgId, agentId, board.projectId);
  if (
    !policy?.repositoryIds.includes(repository.id) ||
    !Object.values(changes).every((a) => a !== undefined && policy.actions.includes(a))
  )
    boardDenied();
  if (
    previous &&
    (previous.revision !== policy.revision ||
      previous.personId !== personId ||
      previous.projectId !== board.projectId ||
      previous.repositoryId !== repository.id ||
      previous.repositoryName !== repository.name)
  )
    boardDenied();
  if (
    !isAllowed(toolAccess(await freshGrantedKeys(db, orgId, agentId), { name: tool, scope: "issues:write" })) ||
    !(await checkGithubCall(db, orgId, agentId, { repo: repository.name })).ok
  )
    boardDenied();

  // The answer and receipts must not name a restricted task in front of other readers, even via a hand-off.
  const readers = await audienceOfAnchors(db, orgId, [channelId, ...(await consultationOrigins(db, orgId, runId))]);
  const audience = new Set(board.audience);
  if (!readers.includes(personId)) boardDenied();
  const outside = readers.filter((id) => !audience.has(id) || !task.audienceUserIds.includes(id));
  if (outside.length) {
    const admins = new Set(
      rowsOf<{ user_id: string }>(await db.execute(membersWhoMaySql(sql`${orgId}::uuid`, "administrator"))).map(
        (r) => r.user_id,
      ),
    );
    if (outside.some((id) => !admins.has(id))) boardDenied();
  }
  const grant: Grant = {
    agentId,
    channelId,
    runId,
    personId,
    projectId: board.projectId,
    revision: policy.revision,
    repositoryId: repository.id,
    repositoryName: repository.name,
    tool,
    changes,
    assignments: {},
  };
  return { grant, trigger: run.triggerMessageId };
}

/** The selected repository is fixed when a task is created. Neither tool input nor the displayed link can redirect it. */
async function destination(db: Executor, s: Scope, id: string) {
  const [link] = await db
    .select({ repository: links.destination })
    .from(links)
    .where(
      and(
        eq(links.orgId, s.orgId),
        eq(links.taskId, id),
        eq(links.provider, TEAM_BOARD),
        eq(links.connectionId, s.connectionId),
      ),
    );
  if (link) return link.repository;
  const [request] = await db
    .select({ data: events.conflict })
    .from(events)
    .where(and(where(s), eq(events.delivery, issueRequestKey(id))));
  const body = request?.data as { projectId?: string; repository?: string } | null;
  return body?.projectId === s.projectId ? body.repository : null;
}

async function mapped(db: Executor, orgId: string, board: TeamBoard, personId: string) {
  const account = board.settings.people[personId];
  const member = await getMembership(db, personId, orgId, { fresh: true });
  if (!member || !account?.id || (!board.audience.includes(personId) && !can(member, "administrator"))) boardDenied();
  return account.id;
}

/** An agent may replace people on the task. Adding an agent would give it the private conversation. */
export type Assigned = { type: "agent" | "person"; id: string };

/** Called inside the task transaction under the task row lock. One outbox record covers all its unsent fields.
 * A later explicit edit replaces only the authority for those fields. An unrelated edit cannot launder a revoked one. */
export async function recordBoardChange(
  db: Executor,
  board: TeamBoard,
  actor: IssueActor,
  task: Target,
  changes: BoardChanges,
  options: {
    create?: { title: string; repository: TeamRepository };
    added?: readonly Assigned[];
    requested?: BoardChanges;
  } = {},
) {
  const meaningful = Object.keys(changes).length > 0;
  if (!meaningful && actor.type === "person") return;
  const { orgId, id } = task;
  if (actor.type === "agent") {
    // Take the locks in the same order as a policy change, then read the current settings.
    await db
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.orgId, orgId), eq(agents.id, actor.agentId)))
      .for("share");
  }
  const s = { orgId, projectId: board.projectId, connectionId: board.connectionId };
  const key = delivery(id);
  const filter = and(where(s), eq(events.delivery, key));
  const [row] = await db.select({ data: events.conflict }).from(events).where(filter).for("update");
  if (!row && actor.type === "person") return;
  const live = await teamBoardOf(db, orgId, task.projectId, true);
  if (!live || live.projectId !== board.projectId || live.connectionId !== board.connectionId) boardDenied();
  const pending = (row?.data as PendingBoardChange | undefined)?.grants ?? [];
  const grants: Grant[] = [];
  for (const grant of pending) {
    const kept = { ...grant.changes };
    for (const key of Object.keys(changes) as Field[]) delete kept[key];
    if (Object.keys(kept).length)
      grants.push({ ...grant, changes: kept, assignments: kept.assignees ? grant.assignments : {} });
  }
  if (actor.type === "agent") {
    const wanted = options.create?.repository.id ?? (await destination(db, s, id));
    const repo = live.settings.repositories.find((r) => r.id === wanted);
    if (!repo || (options.create && options.create.repository.name !== repo.name)) boardDenied();
    const { grant, trigger } = await principal(
      db,
      task,
      actor,
      live,
      repo,
      { ...options.requested, ...changes },
      options.create ? "create_issue" : "update_issue",
    );
    if (!meaningful) return;
    grant.changes = changes;
    for (const a of options.added ?? []) {
      if (a.type !== "person") boardDenied();
      grant.assignments[a.id] = await mapped(db, orgId, live, a.id);
    }
    if (options.create) {
      // Multiple executions of the same request race on the unique delivery key, not a read-before-write.
      const hash = createHash("sha256")
        .update(
          JSON.stringify([
            trigger,
            grant.personId,
            live.projectId,
            repo.id,
            options.create.title.trim().toLowerCase().replace(/\s+/g, " "),
          ]),
        )
        .digest("hex");
      const [reserved] = await db
        .insert(events)
        .values({
          orgId,
          connectionId: s.connectionId,
          provider: TEAM_BOARD,
          delivery: `agent-create:${hash}`,
          resourceId: id,
          origin: "agent",
          actorId: grant.personId,
          checkpoint: "done",
        })
        .onConflictDoNothing()
        .returning({ id: events.resourceId });
      if (!reserved)
        throw new ConflictError(
          "This request already created a task. Check its sync status in Tasks instead of creating another.",
        );
    }
    await recordAudit(db, {
      orgId,
      actor: { type: "agent", id: actor.agentId },
      onBehalfOfUserId: grant.personId,
      action: "github.team_board_delegated",
      target: { type: "issue", id },
      runId: grant.runId,
      channelId: grant.channelId,
      details: { projectId: s.projectId, repositoryId: repo.id, actions: [...new Set(Object.values(changes))] },
    });
    grants.push(grant);
  }
  const latest = grants.at(-1);
  if (!latest) {
    await db.delete(events).where(filter);
    return;
  }
  const conflict: PendingBoardChange = { stamp: Bun.randomUUIDv7(), grants };
  const state = { conflict, checkpoint: "pending", actorId: latest.personId };
  await db
    .insert(events)
    .values({
      orgId,
      connectionId: s.connectionId,
      provider: TEAM_BOARD,
      delivery: key,
      resourceId: id,
      origin: "agent",
      ...state,
    })
    .onConflictDoUpdate({ target: [events.orgId, events.provider, events.connectionId, events.delivery], set: state });
  return latest.personId;
}

export async function pendingBoardChanges(db: Executor, s: Scope, ids: string[]) {
  const found = new Map<string, PendingBoardChange>();
  if (!ids.length) return found;
  const rows = await db
    .select({ id: events.resourceId, data: events.conflict })
    .from(events)
    .where(
      and(where(s), inArray(events.resourceId, ids), sql`${events.delivery} = 'delegate:' || ${events.resourceId}`),
    );
  for (const row of rows) found.set(row.id, row.data as PendingBoardChange);
  return found;
}

/** Only the exact generation checked can be acknowledged. A newer edit is for the next pass. */
export function holdingChange(s: Scope, id: string, pending: PendingBoardChange) {
  return and(where(s), eq(events.delivery, delivery(id)), sql`${events.conflict}->>'stamp' = ${pending.stamp}`);
}

export async function verifyBoardChange(
  db: Executor,
  s: Scope,
  task: Task,
  repo: TeamRepository,
  pending: PendingBoardChange,
) {
  const [now] = await db
    .select({ updatedAt: schema.issues.updatedAt })
    .from(schema.issues)
    .innerJoin(events, holdingChange(s, task.id, pending))
    .where(
      and(
        eq(schema.issues.orgId, s.orgId),
        eq(schema.issues.id, task.id),
        eq(schema.issues.projectId, s.projectId),
        eq(schema.issues.restricted, true),
        isNull(schema.issues.channelId),
      ),
    );
  if (!now || now.updatedAt.getTime() !== task.updatedAt.getTime() || (await destination(db, s, task.id)) !== repo.id)
    boardDenied();
  const live = await teamBoardOf(db, s.orgId, s.projectId);
  if (
    !live ||
    live.connectionId !== s.connectionId ||
    !pending.grants.length ||
    !live.settings.repositories.some((r) => r.id === repo.id && r.private && r.name === repo.name)
  )
    boardDenied();
  for (const grant of pending.grants) {
    if (grant.revoked) boardDenied();
    try {
      await principal(db, task, grant, live, repo, grant.changes, grant.tool, grant);
      for (const [id, account] of Object.entries(grant.assignments))
        if ((await mapped(db, s.orgId, live, id)) !== account) boardDenied();
    } catch (error) {
      // A later restoration of the role cannot resurrect a request already refused. Preserve
      // other people's edits so an authorized replacement of this field can still unblock them.
      if (error instanceof ForbiddenError) {
        grant.revoked = true;
        await db
          .update(events)
          .set({ conflict: pending })
          .where(holdingChange(s, task.id, pending));
      }
      throw error;
    }
  }
}
