import { createHash } from "node:crypto";
import { and, asc, type Database, type Executor, eq, isNull, schema, sql } from "@agenteschat/db";
import type { Agent } from "./agents";
import { answersOthers, audienceOf, isPersonalAgent, REACH_COLUMNS } from "./audience";
import { recordAudit } from "./audit";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import { requireChangePermission, requirePermission } from "./organizations";
import type { Permission } from "./permissions";
import { RUNNING, TEAM_BOARD, type TeamBoardSettings } from "./team-board";

/**
 * Which shared agents may change the tasks of a project shared from GitHub (ADR 0325), and how far. Two controls, both
 * off until an administrator turns them on: the agent's own, and one per project with its repositories and actions.
 * `taskDelegation` is what a change asks before it is made. Nothing here talks to GitHub.
 */
export const TASK_ACTIONS = ["create", "edit", "assign", "status", "sprint", "close"] as const;
export type TaskAction = (typeof TASK_ACTIONS)[number];

export interface AgentTaskDelegation {
  enabled: boolean;
  /** Opaque: goes back with the save it was read for. */
  revision: string;
}

export interface TeamBoardAgents {
  agents: {
    agentId: string;
    name: string;
    /** The agent's own control is on, and it is still one that can be shared. */
    enabled: boolean;
    revision: string;
    repositoryIds: string[];
    actions: TaskAction[];
  }[];
  /** Private ones only. */
  repositories: { id: string; name: string; private: boolean }[];
}

const {
  agents,
  agentTaskDelegations: controls,
  issueProjects,
  projectIntegrations: configs,
  teamBoardAgentPolicies: policies,
} = schema;

const AGENT_RIGHTS: Permission[] = ["administrator", "manage_agents"];
const PROJECT_RIGHTS: Permission[] = [...AGENT_RIGHTS, "manage_connectors"];

/** Read when asked, not on loading: `issues.ts` reaches this module while `audience.ts` is still loading. */
const agentColumns = () => ({
  id: agents.id,
  name: agents.name,
  archivedAt: agents.archivedAt,
  builtin: agents.builtin,
  ...REACH_COLUMNS,
});
type AgentRow = Pick<Agent, keyof ReturnType<typeof agentColumns>>;

/** Active, the workspace's, not one the product ships, and answering someone besides its owner. */
const shareable = (a: AgentRow) =>
  !a.archivedAt && !a.builtin && !isPersonalAgent(a) && answersOthers(audienceOf(a), a.ownerUserId);

const digest = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/** The agent as whoever saves saw it: its control, and who it answers (more people reach what it may do). */
const agentState = (a: AgentRow, control: string | null) => [
  a.id,
  control,
  a.ownerUserId,
  a.ownerRoleId,
  a.audienceMode,
  [...a.audienceUserIds].sort(),
  [...a.audienceRoleIds].sort(),
  a.consultable,
];

/** A workspace agent, held until the transaction ends so its two controls are saved one at a time. */
async function lockAgent(tx: Executor, orgId: string, agentId: string): Promise<AgentRow> {
  const [agent] = await tx
    .select(agentColumns())
    .from(agents)
    .where(
      and(eq(agents.orgId, orgId), eq(agents.id, agentId), eq(agents.scope, "workspace"), isNull(agents.deletedAt)),
    )
    .for("no key update");
  if (!agent) throw new NotFoundError("Agent not found");
  return agent;
}

const changed = () => new ConflictError("Someone changed this meanwhile. Reload and try again", "version_conflict");

async function delegationOf(db: Executor, orgId: string, agentId: string): Promise<AgentTaskDelegation> {
  const [row] = await db
    .select({ ...agentColumns(), enabled: controls.enabled, control: controls.revision })
    .from(agents)
    .leftJoin(controls, and(eq(controls.orgId, agents.orgId), eq(controls.agentId, agents.id)))
    .where(
      and(eq(agents.orgId, orgId), eq(agents.id, agentId), eq(agents.scope, "workspace"), isNull(agents.deletedAt)),
    );
  if (!row) throw new NotFoundError("Agent not found");
  return { enabled: row.enabled ?? false, revision: digest("agent", orgId, agentState(row, row.control)) };
}

export async function getAgentTaskDelegation(db: Database, actorId: string, orgId: string, agentId: string) {
  for (const right of AGENT_RIGHTS) await requirePermission(db, actorId, orgId, right);
  return delegationOf(db, orgId, agentId);
}

/** Turning it off ends what every project granted it, and turning it on again brings none of that back. */
export async function setAgentTaskDelegation(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
  input: AgentTaskDelegation,
): Promise<AgentTaskDelegation> {
  return db.transaction(async (tx) => {
    for (const right of AGENT_RIGHTS) await requireChangePermission(tx, actorId, orgId, right);
    const agent = await lockAgent(tx, orgId, agentId);
    const now = await delegationOf(tx, orgId, agentId);
    if (now.revision !== input.revision) throw changed();
    if (input.enabled && !shareable(agent))
      throw new ValidationError("Only an active agent shared with other people can change shared tasks");
    // Already on: a new revision would end what the projects granted.
    if (input.enabled && now.enabled) return now;
    const row = { enabled: input.enabled, revision: Bun.randomUUIDv7(), updatedBy: actorId, updatedAt: new Date() };
    await tx
      .insert(controls)
      .values({ orgId, agentId, ...row })
      .onConflictDoUpdate({ target: [controls.orgId, controls.agentId], set: row });
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "agent.task_delegation",
      target: { type: "agent", id: agentId },
      details: { enabled: input.enabled },
    });
    return delegationOf(tx, orgId, agentId);
  });
}

/** The project's `github-team` connection, or null. `hold`: nobody disconnects it until the transaction ends. */
async function boardOf(db: Executor, orgId: string, projectId: string, hold = false) {
  const query = db
    .select({
      connectionId: configs.connectionId,
      generation: configs.generation,
      state: configs.state,
      settings: configs.settings,
      archivedAt: issueProjects.archivedAt,
    })
    .from(configs)
    .innerJoin(issueProjects, and(eq(issueProjects.id, configs.projectId), eq(issueProjects.orgId, configs.orgId)))
    .where(and(eq(configs.orgId, orgId), eq(configs.provider, TEAM_BOARD), eq(configs.projectId, projectId)));
  const [row] = await (hold ? query.for("key share", { of: configs }) : query);
  if (!row) return null;
  return {
    projectId,
    connectionId: row.connectionId,
    generation: row.generation,
    running: row.state === RUNNING && !row.archivedAt,
    repositories: (row.settings as TeamBoardSettings).repositories.filter((r) => r.private === true),
  };
}
type Board = NonNullable<Awaited<ReturnType<typeof boardOf>>>;

/** The workspace's own agents (or one of them) with both controls on this project. */
const agentsOn = (db: Executor, orgId: string, projectId: string, agentId?: string) =>
  db
    .select({
      ...agentColumns(),
      enabled: controls.enabled,
      control: controls.revision,
      policy: policies.revision,
      grantedUnder: policies.delegationRevision,
      repositoryIds: policies.repositoryIds,
      actions: policies.actions,
    })
    .from(agents)
    .leftJoin(controls, and(eq(controls.orgId, agents.orgId), eq(controls.agentId, agents.id)))
    .leftJoin(
      policies,
      and(eq(policies.orgId, agents.orgId), eq(policies.agentId, agents.id), eq(policies.projectId, projectId)),
    )
    .where(
      and(
        eq(agents.orgId, orgId),
        agentId ? eq(agents.id, agentId) : undefined,
        eq(agents.scope, "workspace"),
        isNull(agents.builtin),
        isNull(agents.deletedAt),
      ),
    )
    .orderBy(asc(sql`lower(${agents.name})`), asc(agents.id));
type AgentOn = Awaited<ReturnType<typeof agentsOn>>[number];

/** What stands of a grant: given under the agent's control as it is now, in repositories still shared and private. */
function grantOf(board: Board, row: AgentOn): { repositoryIds: string[]; actions: TaskAction[] } {
  const stands = row.enabled && row.control !== null && row.grantedUnder === row.control;
  const repositoryIds = stands
    ? (row.repositoryIds ?? []).filter((id) => board.repositories.some((r) => r.id === id))
    : [];
  return { repositoryIds, actions: repositoryIds.length ? (row.actions ?? []) : [] };
}

const revisionOn = (orgId: string, board: Board, row: AgentOn) =>
  digest("project", orgId, board.projectId, board.generation, row.policy, agentState(row, row.control));

async function agentsOf(db: Executor, orgId: string, board: Board): Promise<TeamBoardAgents> {
  const rows = await agentsOn(db, orgId, board.projectId);
  return {
    agents: rows
      .map((row) => ({
        agentId: row.id,
        name: row.name,
        enabled: !!row.enabled && shareable(row),
        revision: revisionOn(orgId, board, row),
        ...grantOf(board, row),
        shareable: shareable(row),
      }))
      // One that can't be shared any more stays while it has something to take away.
      .filter((a) => a.shareable || a.actions.length > 0)
      .map(({ shareable: _, ...a }) => a),
    repositories: board.repositories.map(({ id, name }) => ({ id, name, private: true })),
  };
}

const noBoard = () => new NotFoundError("This project isn't shared from GitHub");

export async function listTeamBoardAgents(db: Database, actorId: string, orgId: string, projectId: string) {
  for (const right of PROJECT_RIGHTS) await requirePermission(db, actorId, orgId, right);
  const board = await boardOf(db, orgId, projectId);
  if (!board) throw noBoard();
  return agentsOf(db, orgId, board);
}

/** Replaces what one agent may do on the project. Both lists empty revokes, whatever state the board or agent is in. */
export async function setTeamBoardAgent(
  db: Database,
  actorId: string,
  orgId: string,
  projectId: string,
  input: { agentId: string; revision: string; repositoryIds: string[]; actions: TaskAction[] },
): Promise<TeamBoardAgents> {
  const { agentId, repositoryIds } = input;
  const actions = TASK_ACTIONS.filter((a) => input.actions.includes(a));
  // Repeated or unknown entries are a caller that got it wrong: nothing is guessed about a permission.
  if (actions.length !== input.actions.length || new Set(repositoryIds).size !== repositoryIds.length)
    throw new ValidationError("Each repository and action goes once");
  if (!actions.length !== !repositoryIds.length)
    throw new ValidationError("Choose repositories and actions, or neither to take them away");
  return db.transaction(async (tx) => {
    for (const right of PROJECT_RIGHTS) await requireChangePermission(tx, actorId, orgId, right);
    await lockAgent(tx, orgId, agentId);
    const board = await boardOf(tx, orgId, projectId, true);
    if (!board) throw noBoard();
    const [row] = await agentsOn(tx, orgId, projectId, agentId);
    if (!row) throw new NotFoundError("Agent not found");
    if (revisionOn(orgId, board, row) !== input.revision) throw changed();
    if (actions.length) {
      if (!shareable(row) || !row.enabled)
        throw new ValidationError("Let this agent change shared tasks first, in its own settings");
      if (!board.running) throw new ValidationError("This project's sync is paused");
      if (!repositoryIds.every((id) => board.repositories.some((r) => r.id === id)))
        throw new ValidationError("Choose private repositories of this project");
    }
    const policy = {
      connectionId: board.connectionId,
      repositoryIds,
      actions,
      delegationRevision: actions.length ? row.control : null,
      revision: Bun.randomUUIDv7(),
      updatedBy: actorId,
      updatedAt: new Date(),
    };
    await tx
      .insert(policies)
      .values({ orgId, projectId, agentId, ...policy })
      .onConflictDoUpdate({ target: [policies.orgId, policies.projectId, policies.agentId], set: policy });
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: actions.length ? "github.team_board_agent" : "github.team_board_agent_revoked",
      target: { type: "issue_project", id: projectId },
      details: { agentId, repositoryIds, actions },
    });
    return agentsOf(tx, orgId, board);
  });
}

/**
 * What this agent may change on this project now, or null: both controls on, granted under the one that stands, the
 * agent still shared and the board running. `revision` changes with any of it, and with who the agent answers: a change
 * prepared under another one isn't made. Who asks, and what they may do, is the caller's to check.
 */
export async function taskDelegation(
  db: Executor,
  orgId: string,
  agentId: string,
  projectId: string,
): Promise<{ repositoryIds: string[]; actions: TaskAction[]; revision: string } | null> {
  const board = await boardOf(db, orgId, projectId);
  if (!board?.running) return null;
  const [row] = await agentsOn(db, orgId, projectId, agentId);
  if (!row || !shareable(row)) return null;
  const grant = grantOf(board, row);
  return grant.actions.length ? { ...grant, revision: revisionOn(orgId, board, row) } : null;
}
