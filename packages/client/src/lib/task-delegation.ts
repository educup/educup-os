import type { Agent, OrgSummary } from "../api/types";
import { answersOthers, audienceOf, modeOf } from "./audience";
import { can } from "./permissions";

/**
 * Shared agents that change a connected GitHub project's tasks when someone asks (ADR 0325): the agent's own switch,
 * then what each project lets it do. Deleting is never one of the actions.
 */
export const TASK_ACTIONS = ["create", "edit", "assign", "status", "sprint", "close"] as const;
export type TaskAction = (typeof TASK_ACTIONS)[number];

/** The agent's switch. `revision` is opaque: a save sends back the one it read. */
export interface AgentTaskDelegation {
  enabled: boolean;
  revision: string;
}
/** What one agent may do in one project. Both lists empty: nothing. */
export interface TaskAgent {
  agentId: string;
  name: string;
  /** Its own switch is on: without it nothing here counts. */
  enabled: boolean;
  revision: string;
  repositoryIds: string[];
  actions: TaskAction[];
}
export interface TaskAgents {
  agents: TaskAgent[];
  repositories: { id: string; name: string; private: boolean }[];
}
export type TaskAgentInput = Pick<TaskAgent, "agentId" | "revision" | "repositoryIds" | "actions">;

type Org = Pick<OrgSummary, "permissions"> | null | undefined;
type Who = Pick<Agent, "scope" | "builtin" | "former" | "canManage">;

/** Whether the agent's switch shows: to administrators who manage agents, on a shared agent still in the team. */
export const setsTaskDelegation = (org: Org, agent: Who | null | undefined) =>
  can(org, "administrator") &&
  can(org, "manage_agents") &&
  !!agent &&
  agent.scope !== "personal" &&
  !agent.builtin &&
  !agent.former &&
  agent.canManage !== false;

/**
 * Whether the switch can go on: only for an agent that answers someone besides its owner. A people list this person
 * wasn't sent counts as shared: the server decides.
 */
export const sharesTasks = (agent: Agent) =>
  (modeOf(agent) === "people" && !agent.audience) || answersOthers(audienceOf(agent), agent.ownerUserId);

/** Whether a connected project's agent permissions show: they hand out what the connection reaches too. */
export const setsTaskAgents = (org: Org) =>
  can(org, "administrator") && can(org, "manage_agents") && can(org, "manage_connectors");

/** The choice for one agent, over the version of its permissions it started from. */
export type TaskAgentDraft = TaskAgentInput;

export const hasTaskAccess = (a: Pick<TaskAgent, "repositoryIds" | "actions">) =>
  a.repositoryIds.length > 0 || a.actions.length > 0;

/** An agent's saved permissions as a choice, without repositories the project no longer shares. */
export const taskAgentDraft = (a: TaskAgent, repositories: readonly { id: string }[]): TaskAgentDraft => ({
  agentId: a.agentId,
  revision: a.revision,
  repositoryIds: repositories.filter((r) => a.repositoryIds.includes(r.id)).map((r) => r.id),
  actions: TASK_ACTIONS.filter((x) => a.actions.includes(x)),
});

const flip = <T>(list: readonly T[], x: T) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);
export const toggleTaskRepository = (d: TaskAgentDraft, id: string): TaskAgentDraft => ({
  ...d,
  repositoryIds: flip(d.repositoryIds, id),
});
export const toggleTaskAction = (d: TaskAgentDraft, action: TaskAction): TaskAgentDraft => ({
  ...d,
  actions: TASK_ACTIONS.filter((x) => (x === action ? !d.actions.includes(x) : d.actions.includes(x))),
});

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));
export const sameTaskAccess = (a: TaskAgentDraft, b: TaskAgentDraft) =>
  sameSet(a.repositoryIds, b.repositoryIds) && sameSet(a.actions, b.actions);

/** One list alone would give nothing: repositories need actions, and actions repositories. Neither takes it all away. */
export const wholeTaskAccess = (d: TaskAgentDraft) => d.repositoryIds.length > 0 === d.actions.length > 0;
