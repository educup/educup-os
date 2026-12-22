import type { TeamAccount, TeamBoardChoice, TeamBoardPlan } from "../api/team-board-types";
import type { Member } from "../api/types";

/**
 * Sharing a GitHub project as the workspace's own tasks (ADR 0325): what the person chooses, started from the plan the
 * server proposes, so a board connects with a look and one press.
 */
export interface TeamBoardDraft {
  roleIds: string[];
  userIds: string[];
  repositories: string[];
  defaultRepository: string | null;
  /** The column of each status, or null: a new one of its name. */
  statuses: Record<string, string | null>;
  /** Each person's GitHub account id. */
  people: Record<string, string>;
}

/** Each person's account, of the ones known whose they are. */
export const peopleOf = (accounts: readonly TeamAccount[]): Record<string, string> =>
  Object.fromEntries(accounts.flatMap((a) => (a.userId ? [[a.userId, a.id]] : [])));

export const accountName = (a: TeamAccount) => (a.name ? `${a.login} (${a.name})` : a.login);

export function teamDraft(plan: TeamBoardPlan): TeamBoardDraft {
  // One private repository is no choice.
  const [only, ...others] = plan.repositories.filter((r) => r.private);
  return {
    roleIds: [],
    userIds: [],
    repositories: plan.repositories.map((r) => r.id),
    defaultRepository: only && others.length === 0 ? only.id : null,
    statuses: Object.fromEntries(plan.statuses.map((s) => [s.id, s.columnId])),
    people: peopleOf(plan.accounts),
  };
}

const flip = (list: readonly string[], id: string) =>
  list.includes(id) ? list.filter((x) => x !== id) : [...list, id];

export const toggleRole = (d: TeamBoardDraft, id: string): TeamBoardDraft => ({ ...d, roleIds: flip(d.roleIds, id) });
export const togglePerson = (d: TeamBoardDraft, id: string): TeamBoardDraft => ({
  ...d,
  userIds: flip(d.userIds, id),
});
/** Taking a repository off takes it off as the one new tasks go to. */
export function toggleRepository(d: TeamBoardDraft, id: string): TeamBoardDraft {
  const repositories = flip(d.repositories, id);
  return {
    ...d,
    repositories,
    defaultRepository: d.defaultRepository && repositories.includes(d.defaultRepository) ? d.defaultRepository : null,
  };
}
/** A column holds one status: taken by another, that one gets a column of its own. */
export function placeStatus(d: TeamBoardDraft, status: string, column: string | null): TeamBoardDraft {
  const statuses = Object.fromEntries(
    Object.entries(d.statuses).map(([id, at]) => [id, at !== null && at === column ? null : at]),
  );
  return { ...d, statuses: { ...statuses, [status]: column } };
}
/** An account is one person's: given to someone, it leaves whoever had it. Null: they have none. */
export function giveAccount(people: Record<string, string>, userId: string, account: string | null) {
  const rest = Object.fromEntries(Object.entries(people).filter(([id, a]) => a !== account && id !== userId));
  return account ? { ...rest, [userId]: account } : rest;
}
/** Picked again, it is nobody's. */
export const matchAccount = (d: TeamBoardDraft, userId: string, account: string): TeamBoardDraft => ({
  ...d,
  people: giveAccount(d.people, userId, d.people[userId] === account ? null : account),
});

/** Who will see the tasks, besides administrators. */
export const teamPeople = (d: Pick<TeamBoardDraft, "roleIds" | "userIds">, members: readonly Member[]) =>
  members.filter((m) => d.userIds.includes(m.userId) || m.roleIds?.some((id) => d.roleIds.includes(id)));

/** Everything connecting needs, or null while something is still to choose. */
export function teamChoice(plan: TeamBoardPlan, d: TeamBoardDraft, members: readonly Member[]): TeamBoardChoice | null {
  const people = new Set(teamPeople(d, members).map((m) => m.userId));
  if (people.size === 0 || !d.defaultRepository) return null;
  return {
    remoteProject: plan.remoteProject,
    audience: { roleIds: d.roleIds, userIds: d.userIds },
    repositories: d.repositories,
    defaultRepository: d.defaultRepository,
    statuses: Object.fromEntries(
      plan.statuses.map((s) => {
        const columnId = d.statuses[s.id];
        return [s.id, columnId ? { columnId } : { stage: s.stage }];
      }),
    ),
    priorities: Object.fromEntries(plan.priorities.map((p) => [p.id, p.priority])),
    people: Object.fromEntries(Object.entries(d.people).filter(([id]) => people.has(id))),
  };
}
