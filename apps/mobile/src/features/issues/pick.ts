import type { Actor, IssueColumn, IssueProjectRef, TeamRepository } from "@agenteschat/client";
import { type AudienceChoice, EVERYONE } from "@agenteschat/client/lib/who-sees";
import type { TaskReaders } from "./assignable";

/**
 * A task's field picked on its own pushed screen (ADR 0135: screens, never a list opened in place in the form): what is
 * picked, the value now and how a choice goes back to whoever pushed the screen (Nova tarefa, a task's head, Tarefas'
 * project filter). The caller starts it before pushing `/issues/pick` (a route can't carry a callback), as the agent
 * picker does (`dashboards/agent-pick.ts`); the screen ends it when it closes.
 */
export type TaskPick =
  /**
   * Who does it, several at once (ADR 0188): each tap adds one or takes one off and is written back at once, with the
   * list before it (`was`); the picker stays open until the bar's back. A save returns its promise: when it rejects,
   * the tap is taken back on screen. `readers`: who sees the task, the only people it can be given to; left out,
   * everyone (a new task's list of people takes in whoever it is given to).
   */
  | { what: "who"; value: readonly Actor[]; readers?: TaskReaders; apply: (who: Actor[], was: Actor[]) => unknown }
  /** A task's project (its own stays listed when archived), or none; undefined: several tasks that differ. */
  | { what: "project"; value: IssueProjectRef | null | undefined; apply: (projectId: string | null) => void }
  /** Tarefas' filter: every task (""), a project's id, or the tasks with none (`NO_PROJECT`). */
  | { what: "projectFilter"; value: string; apply: (key: string) => void }
  /** A board column, grouped by stage. */
  | { what: "column"; value: string | null; apply: (column: IssueColumn) => void }
  /** The repository a new task's issue is made in, when its project is shared from GitHub (ADR 0325). */
  | { what: "repository"; value: string; repositories: readonly TeamRepository[]; apply: (id: string) => void }
  /** A task's labels, several at once: each tap is written back at once. */
  | { what: "labels"; value: readonly string[]; projectId: string | null; apply: (labels: string[]) => void }
  /** One label for several tasks: a known one or a new one, taken on its tap. */
  | { what: "label"; value: readonly string[]; projectId: string | null; apply: (label: string) => void }
  /** Who sees a task being written: written back as each option is tapped. */
  | { what: "sees"; value: AudienceChoice; apply: (choice: AudienceChoice) => void };

let current: TaskPick | null = null;

/** Starts a pick; the caller pushes `/issues/pick` next, which takes it as it opens. */
export function openTaskPick(pick: TaskPick) {
  current = pick;
}

/**
 * Ends `pick` (the one a screen showed): a pick started meanwhile for the next screen (a field tapped again while the
 * last picker was still sliding away) stays.
 */
export function closeTaskPick(pick: TaskPick | null) {
  if (pick && current === pick) current = null;
}

export const taskPickNow = (): TaskPick | null => current;

/** Two assignees are the same one (nobody included). */
export const sameActor = (a: Actor | null, b: Actor | null) =>
  (a?.type ?? null) === (b?.type ?? null) && a?.id === b?.id;

/** `list` with `who` taken off when it has them, else added last: one tap on the who picker. */
export const toggleActor = (list: readonly Actor[], who: Actor): Actor[] =>
  list.some((a) => sameActor(a, who)) ? list.filter((a) => !sameActor(a, who)) : [...list, who];

/**
 * The agent a change of a task's assignees puts on it as its first agent (`next` adds an agent while `was` has none):
 * that agent is asked and starts, as a single pick always did; with an agent on it already, another one only gets the
 * task (ADR 0188).
 */
export const firstAgentAdded = (was: readonly Actor[], next: readonly Actor[]): Actor | null =>
  was.some((a) => a.type === "agent")
    ? null
    : (next.find((a) => a.type === "agent" && !was.some((w) => sameActor(w, a))) ?? null);

/** A GitHub link may refer to a private repository. Never default to sharing it with the workspace. */
export function initialTaskAudience(fromGitHub: boolean, meId: string | null | undefined): AudienceChoice {
  return fromGitHub ? { mode: "people", userIds: meId ? [meId] : [] } : EVERYONE;
}

/** A list of people that names someone, or everyone: a task can be created with it. */
export const audienceReady = (a: AudienceChoice) => a.mode === "everyone" || a.userIds.length > 0;
