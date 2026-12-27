import type { KeyWrapper, PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, inArray, ne, schema, sql } from "@agenteschat/db";
import { recordAudit } from "./audit";
import { ValidationError } from "./errors";
import type { GitHubAppAccess } from "./git/github-call";
import { githubCardPreferences, privateProjectReader } from "./git/github-preview-grants";
import { projectQueries } from "./git/github-project-read-queries";
import { projectRepositories } from "./git/github-projects-api";
import { type BoardField, teamGithub } from "./git/team-board-github";
import { boardColumns, createIssueColumn } from "./issue-columns";
import type { IssuePriority, IssueStatus } from "./issues";
import { can, getMembership, requireChangePermission } from "./organizations";
import {
  activeProject,
  openTasksOf,
  RUNNING,
  requireBoardReader,
  TEAM_BOARD,
  type TeamBoardSettings,
  type TeamRepository,
  teamAudience,
  teamBoardOf,
  wakeTeamBoard,
} from "./team-board";

import { type BoardBase, boardText, DESCRIPTION_MAX } from "./team-board-merge";

const { projectIntegrations: configs, issueProjects, projectItemLinks: cards, taskExternalLinks: links } = schema;

export interface TeamConnectDeps {
  db: Database;
  access: GitHubAppAccess;
  wrapper: KeyWrapper;
  pubsub?: PubSub;
}
type Who = { orgId: string; projectId: string; actorId: string };
type Remote = { installation: string; number: number };

/** Where a status of the GitHub project goes: a column the workspace has, or one made on connecting. */
export interface PlannedStatus {
  /** The option on GitHub. */
  id: string;
  name: string;
  /** Null: a new column of this name, in `stage`. */
  columnId: string | null;
  stage: IssueStatus;
}
export interface TeamBoardPlan {
  remoteProject: string;
  title: string;
  public: boolean;
  /** Open issues on it now, in every repository. */
  open: number;
  repositories: TeamRepository[];
  statuses: PlannedStatus[];
  priorities: { id: string; name: string; priority: IssuePriority }[];
  sprint: { id: string; name: string } | null;
  /** The GitHub accounts that can have an issue, each with the person known to be theirs. */
  accounts: { id: string; login: string; name: string | null; userId: string | null }[];
}
export interface TeamBoardChoice {
  remoteProject: string;
  audience: { roleIds: string[]; userIds: string[] };
  repositories: string[];
  defaultRepository: string;
  /** The column of each status by its option's id: an existing one, or a stage to make one of its name in. */
  statuses: Record<string, { columnId: string } | { stage: IssueStatus }>;
  priorities: Record<string, IssuePriority>;
  /** Each person's GitHub account id. */
  people: Record<string, string>;
}

const plain = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z]+/g, " ")
    .trim();

/** The names a project's own templates and teams give each stage, in the apps' languages. The first word list to match. */
const STAGE_NAMES: [IssueStatus, RegExp][] = [
  ["canceled", /^(cancel(l?ed|ado|ada)?|won t do|descartad[oa]|not planned)$/],
  ["done", /^(done|complete(d)?|closed|shipped|released|hech[oa]|terminad[oa]|complet(ad[oa]|o)|conclu[a-z]+|feito)$/],
  ["in_review", /(review|revision|revisao|testing|test|qa|prueba|teste|merge|approval|aprobacion|staging)/],
  ["in_progress", /(progress|progreso|andamento|doing|blocked|bloquead[oa]|on hold|en curso|wip)/],
  ["todo", /.*/],
];
/** The stage's own column, not one beside it. */
const STAGE_ITSELF: Partial<Record<IssueStatus, RegExp>> = {
  todo: /^(to ?do|por hacer|a fazer|pendiente|pendente|ready)$/,
  in_progress: /^(in progress|en progreso|en curso|em andamento|doing|wip)$/,
  in_review: /^(in review|review|en revision|em revisao)$/,
  done: /.*/,
  canceled: /.*/,
};
const stageOf = (name: string) => STAGE_NAMES.find(([, names]) => names.test(plain(name)))?.[0] ?? "todo";

type Column = { id: string; stage: IssueStatus; name: string | null };

/** Each status with the column it belongs in: one of its name, its stage's own, or a new one beside it. */
export function planStatuses(options: { id: string; name: string }[], columns: Column[]): PlannedStatus[] {
  const taken = new Set<string>();
  const planned = new Map<string, PlannedStatus>();
  const take = (o: { id: string; name: string }, column: Column | undefined) => {
    if (!column || taken.has(column.id)) return;
    taken.add(column.id);
    planned.set(o.id, { ...o, columnId: column.id, stage: column.stage });
  };
  for (const o of options)
    take(
      o,
      columns.find((c) => c.name && plain(c.name) === plain(o.name)),
    );
  for (const o of options) {
    const stage = stageOf(o.name);
    if (planned.has(o.id) || !STAGE_ITSELF[stage]?.test(plain(o.name))) continue;
    take(
      o,
      columns.find((c) => c.stage === stage && c.name === null),
    );
  }
  return options.map((o) => planned.get(o.id) ?? { ...o, columnId: null, stage: stageOf(o.name) });
}

/** "Hight" is what a real board says: the start of the word decides. */
export function planPriorities(options: { id: string; name: string }[]) {
  const priorityOf = (name: string): IssuePriority => {
    const s = plain(name);
    if (/^(low|baj|baix|min|p[34])/.test(s)) return "low";
    if (/^(high|alt|max|urg|crit|p[01])/.test(s)) return "high";
    return "normal";
  };
  return options.map((o) => ({ ...o, priority: priorityOf(o.name) }));
}

const single = (fields: BoardField[], names: RegExp) =>
  fields.find((f) => f.dataType === "SINGLE_SELECT" && names.test(plain(f.name)));
/** The date field that is a task's due date: by its name, or the only one there is. */
export function deadlineField(fields: BoardField[]) {
  const dates = fields.filter((f) => f.dataType === "DATE");
  const named = /^(deadline|due( date)?|fecha limite|vencimiento|entrega|prazo|data limite)$/;
  return dates.find((f) => named.test(plain(f.name))) ?? (dates.length === 1 ? dates[0] : undefined);
}
const statusField = (fields: BoardField[]) => single(fields, /^(status|estado|stage|etapa)$/);
export const priorityField = (fields: BoardField[]) => single(fields, /^(priority|prioridad|prioridade)$/);

async function requireConnector(db: Database, who: Who) {
  await requireChangePermission(db, who.actorId, who.orgId, "manage_connectors");
  // Sharing private issues with people GitHub didn't let in is an administrator's decision.
  await requireChangePermission(db, who.actorId, who.orgId, "administrator");
  const prefs = await githubCardPreferences(db, who.orgId, who.actorId);
  const [project] = await db
    .select({ id: issueProjects.id })
    .from(issueProjects)
    .where(activeProject(who.orgId, who.projectId));
  if (!project || !prefs.privateEnabled || !prefs.privateSyncEnabled) throw Error("project.denied");
}

/**
 * What the administrator reads on GitHub with their own account: only that can be shared here. The installed app may
 * see repositories they can't.
 */
async function readable(deps: TeamConnectDeps, who: Who, { installation, number }: Remote) {
  const { db, access, wrapper } = deps;
  const app = access.app();
  if (!app?.clientId) throw Error("project.denied");
  const read = privateProjectReader(
    db,
    wrapper,
    { ...access.http, clientSecret: app.clientSecret },
    app.clientId,
    who.orgId,
    who.actorId,
    installation,
  );
  const own = await read<{ organization: { projectV2: { id: string } | null } }>(projectQueries.Fields, { number });
  const id = own.organization?.projectV2?.id;
  if (!id) throw Error("project.denied");
  const installed = await projectRepositories(db, access, { ...who, installation }, true);
  const repositories: TeamRepository[] = [];
  for (let at = 0; at < installed.length; at += 100) {
    const batch = installed.slice(at, at + 100);
    const { nodes } = await read<{ nodes: ({ id: string; nameWithOwner: string } | null)[] }>(
      projectQueries.PrivateRepositories,
      { ids: batch.map((r) => r.id) },
    );
    const names = new Map(nodes.flatMap((n) => (n ? [[n.id, n.nameWithOwner]] : [])));
    for (const r of batch)
      if (names.get(r.id)?.toLowerCase() === r.name.toLowerCase())
        repositories.push({ id: r.id, name: names.get(r.id) as string, private: !!r.private });
  }
  return { id, repositories: repositories.sort((a, b) => a.name.localeCompare(b.name)) };
}

/** Everything the choice needs, with a choice already made for each: nothing is written. */
export async function planTeamBoard(deps: TeamConnectDeps, who: Who, remote: Remote): Promise<TeamBoardPlan> {
  const { db, access } = deps;
  await requireConnector(db, who);
  const mine = await readable(deps, who, remote);
  const gh = teamGithub(db, access, { ...who, installation: remote.installation });
  const board = await gh.board(remote.number);
  if (board.id !== mine.id) throw Error("project.denied");
  const status = statusField(board.fields);
  if (!status) throw new ValidationError("This GitHub project has no Status field", "project.no_status");
  const sprint = board.fields.find((f) => f.dataType === "ITERATION");
  const accounts = await accountsOf(gh, mine.repositories);
  const known = await knownAccounts(
    db,
    who.orgId,
    accounts.map((a) => String(a.databaseId)),
  );
  return {
    remoteProject: board.id,
    title: board.title,
    public: board.public,
    open: board.open,
    repositories: mine.repositories,
    statuses: planStatuses(status.options, await boardColumns(db, who.orgId)),
    priorities: planPriorities(priorityField(board.fields)?.options ?? []),
    sprint: sprint ? { id: sprint.id, name: sprint.name } : null,
    accounts: accounts
      .map(({ id, databaseId, login, name }) => ({ id, login, name, userId: known.get(String(databaseId)) ?? null }))
      .sort((a, b) => a.login.localeCompare(b.login)),
  };
}

/** Whoever signed in here with that very GitHub account. */
async function knownAccounts(db: Database, orgId: string, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const { accounts, organizationMembers: members } = schema;
  const rows = await db
    .select({ external: accounts.accountId, userId: accounts.userId })
    .from(accounts)
    .innerJoin(members, and(eq(members.orgId, orgId), eq(members.userId, accounts.userId)))
    .where(and(eq(accounts.providerId, "github"), inArray(accounts.accountId, ids)));
  return new Map(rows.map((r) => [r.external, r.userId]));
}

/** Connects the project and leaves its first pass due at once. */
export async function connectTeamBoard(deps: TeamConnectDeps, who: Who, remote: Remote, choice: TeamBoardChoice) {
  const { db, access, pubsub } = deps;
  const { orgId, projectId, actorId } = who;
  await requireConnector(db, who);
  const mine = await readable(deps, who, remote);
  if (mine.id !== choice.remoteProject) throw Error("project.denied");
  const audience = await teamAudience(db, orgId, choice.audience);
  if (!audience.length) throw new ValidationError("Choose who sees it", "issue.audience_empty");
  if ((await openTasksOf(db, orgId, projectId)) > 0)
    throw new ValidationError(
      "This project has tasks the whole workspace sees. Connect an empty project instead",
      "project.has_tasks",
    );
  const repositories = mine.repositories.filter((r) => choice.repositories.includes(r.id));
  const first = repositories.find((r) => r.id === choice.defaultRepository);
  if (repositories.length !== new Set(choice.repositories).size || !first) throw Error("project.denied");
  if (!first.private)
    throw new ValidationError("The default repository can't be a public one", "project.default_public");
  const gh = teamGithub(db, access, { ...who, installation: remote.installation });
  const board = await gh.board(remote.number);
  const status = statusField(board.fields);
  if (board.id !== mine.id || !status) throw Error("project.denied");

  const people = await matchedPeople(db, orgId, choice.people, await accountsOf(gh, repositories), audience);

  // One live connection per GitHub project, and per Tasks project: another kind here is ended first.
  const [other] = await db
    .select({ projectId: configs.projectId, provider: configs.provider })
    .from(configs)
    .where(
      and(
        eq(configs.orgId, orgId),
        ne(configs.state, "disconnected"),
        ne(configs.state, "completed"),
        sql`(${configs.projectId} = ${projectId} or ${configs.remoteProject} = ${board.id})`,
      ),
    );
  if (other) throw Error("project.connected_elsewhere");

  const options = await columnsFor(deps, who, status.options, choice.statuses);
  const columns = await boardColumns(db, orgId);
  const firstOf = (stage: IssueStatus) => columns.find((c) => c.stage === stage)?.id ?? "";
  const priority = priorityField(board.fields);
  const levels = priority && planned(priority.options, choice.priorities);
  const sprint = board.fields.find((f) => f.dataType === "ITERATION");
  const settings: TeamBoardSettings = {
    number: remote.number,
    actorId,
    audience: choice.audience,
    repositories,
    defaultRepository: first.id,
    status: { id: status.id, options, empty: firstOf("todo"), notPlanned: firstOf("canceled") },
    ...(priority && levels ? { priority: { id: priority.id, ...levels } } : {}),
    // Work not planned yet has no sprint.
    ...(sprint ? { sprint: { id: sprint.id, skip: backlogOf(status.options, options) } } : {}),
    people,
  };
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`team-board:${orgId}`}))`);
    const row = {
      orgId,
      projectId,
      provider: TEAM_BOARD,
      connectionId: remote.installation,
      remoteProject: board.id,
      mode: "two-way",
      settings,
      state: "active",
      nextSync: new Date(),
      failures: 0,
      lease: null,
      leaseUntil: null,
      cursor: null,
      lastSuccess: null,
    };
    // Its past connection, or another project's that ended, gives the board up.
    await tx
      .delete(configs)
      .where(
        and(
          eq(configs.orgId, orgId),
          eq(configs.provider, TEAM_BOARD),
          sql`(${configs.projectId} = ${projectId} or ${configs.remoteProject} = ${board.id})`,
        ),
      );
    // Connecting again brings back what was deleted here meanwhile: a clean start, never a hole nobody can explain.
    await tx.delete(cards).where(
      and(
        eq(cards.orgId, orgId),
        eq(cards.provider, TEAM_BOARD),
        eq(cards.connectionId, remote.installation),
        eq(cards.remoteProject, board.id),
        sql`not exists (select 1 from ${links} l where l.org_id = ${cards.orgId} and l.provider = ${cards.provider}
          and l.connection_id = ${cards.connectionId} and l.resource_id = ${cards.resourceId})`,
      ),
    );
    await tx.insert(configs).values(row);
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "github.team_board_connected",
      target: { type: "issue_project", id: projectId },
      details: {
        number: remote.number,
        repositories: repositories.length,
        roleIds: choice.audience.roleIds,
        userIds: choice.audience.userIds,
      },
    });
  });
  return teamBoardStatus({ db, pubsub }, who);
}

const planned = (options: { id: string; name: string }[], chosen: Record<string, IssuePriority>) => {
  const read = planPriorities(options).map((o) => ({ ...o, priority: chosen[o.id] ?? o.priority }));
  // Each priority is written as the first option that reads as it. A board without one of the three has no field here.
  const written = Object.fromEntries([...read].reverse().map((o) => [o.priority, o.id])) as Record<
    IssuePriority,
    string
  >;
  if (!written.low || !written.normal || !written.high) return null;
  return {
    options: written,
    aliases: Object.fromEntries(
      read.filter((o) => written[o.priority] !== o.id).map((o) => [o.id, o.priority]),
    ) as Record<string, IssuePriority>,
  };
};

const backlogOf = (all: { id: string; name: string }[], options: Record<string, string>) =>
  all.filter((o) => /^(backlog|ideas|icebox|someday)/.test(plain(o.name))).flatMap((o) => options[o.id] ?? []);

type Account = { id: string; databaseId: number; login: string; name: string | null };

/** Who can be assigned differs by repository: the ones a team writes in most cover it. */
async function accountsOf(gh: ReturnType<typeof teamGithub>, repositories: TeamRepository[]) {
  const found = new Map<string, Account>();
  for (const r of repositories.filter((r) => r.private).slice(0, 5))
    for (const p of await gh.people(r.id)) found.set(p.id, p);
  return [...found.values()];
}

/** Each person with their GitHub account, both checked: someone who sees the tasks, an account that can have an issue. */
async function matchedPeople(
  db: Database,
  orgId: string,
  chosen: Record<string, string>,
  accounts: Account[],
  audience: string[],
) {
  const people: TeamBoardSettings["people"] = {};
  for (const [userId, accountId] of Object.entries(chosen)) {
    const account = accounts.find((a) => a.id === accountId);
    const member = await getMembership(db, userId, orgId, { fresh: true });
    if (!account || !member || !(audience.includes(userId) || can(member, "administrator")))
      throw new ValidationError("That person can't have this project's issues", "project.person");
    if (Object.values(people).some((p) => p.id === accountId))
      throw new ValidationError("A GitHub account is one person's", "project.person");
    people[userId] = { id: accountId, login: account.login };
  }
  return people;
}

/** The column of every status, the missing ones made. No two statuses share one: each has to be written back. */
async function columnsFor(
  deps: TeamConnectDeps,
  { orgId, actorId }: Who,
  statuses: { id: string; name: string }[],
  chosen: TeamBoardChoice["statuses"],
) {
  const options: Record<string, string> = {};
  let columns = await boardColumns(deps.db, orgId);
  for (const { id } of statuses) {
    const to = chosen[id];
    if (!to) throw new ValidationError("Choose a column for every status", "project.status_missing");
    if ("columnId" in to) {
      if (!columns.some((c) => c.id === to.columnId)) throw Error("project.stale");
      options[id] = to.columnId;
    }
  }
  if (new Set(Object.values(options)).size !== Object.keys(options).length)
    throw new ValidationError("Two statuses can't share a column", "project.status_shared");
  for (const { id, name } of statuses) {
    const to = chosen[id];
    if (!to || "columnId" in to) continue;
    const free = (list: typeof columns) =>
      list.find(
        (c) =>
          c.stage === to.stage &&
          c.name !== null &&
          plain(c.name) === plain(name) &&
          !Object.values(options).includes(c.id),
      );
    // Made by an earlier try that failed further on: the same column, never a second one.
    if (!free(columns)) {
      await createIssueColumn(deps, actorId, orgId, { name, stage: to.stage });
      columns = await boardColumns(deps.db, orgId);
    }
    const made = free(columns);
    if (!made) throw Error("project.stale");
    options[id] = made.id;
  }
  return options;
}

export interface TeamBoardStatus {
  state: string;
  number: number;
  failures: number;
  lastSuccess: string | null;
  syncing: boolean;
  repositories: TeamRepository[];
  defaultRepository: string;
  audience: TeamBoardSettings["audience"];
  tasks: number;
}

/** The connection as whoever sees its tasks may read it: the new task's form asks for its repositories. */
export async function teamBoardStatus(
  { db }: Pick<TeamConnectDeps, "db" | "pubsub">,
  { orgId, projectId, actorId }: Who,
): Promise<TeamBoardStatus | null> {
  const board = await teamBoardOf(db, orgId, projectId);
  if (!board) return null;
  await requireBoardReader(db, orgId, actorId, board);
  const [row] = await db
    .select()
    .from(configs)
    .where(and(eq(configs.orgId, orgId), eq(configs.provider, TEAM_BOARD), eq(configs.projectId, projectId)));
  if (!row) return null;
  const { issues } = schema;
  const [count] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(links)
    .innerJoin(issues, and(eq(issues.id, links.taskId), eq(issues.projectId, projectId)))
    .where(and(eq(links.orgId, orgId), eq(links.provider, TEAM_BOARD)));
  return {
    state: row.state,
    number: board.settings.number,
    failures: row.failures,
    lastSuccess: row.lastSuccess?.toISOString() ?? null,
    syncing: !!row.leaseUntil && row.leaseUntil > new Date(),
    repositories: board.settings.repositories,
    defaultRepository: board.settings.defaultRepository,
    audience: board.settings.audience,
    tasks: count?.n ?? 0,
  };
}

/**
 * Whose GitHub account is whose, on a connection that runs: someone who joined the team after it was made. `chosen`
 * replaces every match, and the next pass takes it to the tasks and issues already there.
 */
export async function matchTeamBoard(
  deps: Pick<TeamConnectDeps, "db" | "access">,
  who: Who,
  chosen?: Record<string, string>,
): Promise<TeamBoardPlan["accounts"]> {
  const { db, access } = deps;
  const { orgId, projectId, actorId } = who;
  await requireChangePermission(db, actorId, orgId, "manage_connectors");
  await requireChangePermission(db, actorId, orgId, "administrator");
  const board = await teamBoardOf(db, orgId, projectId);
  if (!board) throw Error("project.denied");
  const gh = teamGithub(db, access, { orgId, actorId: board.settings.actorId, installation: board.connectionId });
  const accounts = await accountsOf(gh, board.settings.repositories);
  let people = board.settings.people;
  if (chosen) {
    people = await matchedPeople(db, orgId, chosen, accounts, board.audience);
    await db.transaction(async (tx) => {
      // Only the matches: what else a pass or another administrator changed meanwhile stays.
      const saved = await tx
        .update(configs)
        .set({
          settings: sql`jsonb_set(${configs.settings}, '{people}', ${JSON.stringify(people)}::jsonb)`,
          nextSync: sql`case when ${configs.failures} > 0 then ${configs.nextSync} else now() end`,
        })
        .where(
          and(
            eq(configs.orgId, orgId),
            eq(configs.provider, TEAM_BOARD),
            eq(configs.projectId, projectId),
            eq(configs.connectionId, board.connectionId),
          ),
        )
        .returning({ id: configs.projectId });
      if (!saved.length) throw Error("project.denied");
      await recordAudit(tx, {
        orgId,
        actor: { type: "person", id: actorId },
        action: "github.team_board_people",
        target: { type: "issue_project", id: projectId },
        details: { count: Object.keys(people).length },
      });
    });
  }
  const whose = new Map(Object.entries(people).map(([userId, a]) => [a.id, userId]));
  return accounts
    .map(({ id, login, name }) => ({ id, login, name, userId: whose.get(id) ?? null }))
    .sort((a, b) => a.login.localeCompare(b.login));
}

export async function manageTeamBoard(
  deps: Pick<TeamConnectDeps, "db" | "pubsub">,
  who: Who,
  action: "sync" | "pause" | "resume" | "disconnect",
) {
  const { db } = deps;
  const { orgId, projectId, actorId } = who;
  await requireChangePermission(db, actorId, orgId, "manage_connectors");
  await requireChangePermission(db, actorId, orgId, "administrator");
  const where = and(eq(configs.orgId, orgId), eq(configs.provider, TEAM_BOARD), eq(configs.projectId, projectId));
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(configs).where(where).for("update");
    if (!row) throw Error("project.denied");
    if (action === "disconnect") {
      // The tasks stay, limited to the people they had; GitHub's issues stay too. Nothing follows the other any more.
      await tx.delete(configs).where(where);
    } else {
      if (row.state !== (action === "resume" ? "paused" : RUNNING)) throw Error("project.denied");
      const waiting = row.failures > 0 && row.nextSync && row.nextSync > new Date();
      await tx
        .update(configs)
        .set({
          state: action === "pause" ? "paused" : RUNNING,
          // GitHub's own wait is never skipped by a press.
          ...(waiting ? {} : { nextSync: new Date() }),
          ...(action === "sync" ? {} : { lease: null, leaseUntil: null }),
        })
        .where(where);
    }
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: `github.team_board_${action}`,
      target: { type: "issue_project", id: projectId },
      details: {},
    });
  });
  return teamBoardStatus(deps, who);
}

/** Check the administrator's current project and repository grants on every review.
 * Store the decision on the same link. The worker compares both texts again before
 * applying it. Access to sync status alone never discloses either version. */
export async function teamDescriptions(
  deps: TeamConnectDeps,
  who: Who,
  resolve?: { taskId: string; revision: string; description: string },
) {
  const { db } = deps;
  const { orgId, actorId, projectId } = who;
  await requireConnector(db, who);
  const board = await teamBoardOf(db, orgId, projectId);
  if (!board || board.state !== RUNNING) throw Error("project.denied");
  await requireBoardReader(db, orgId, actorId, board);
  const current = await readable(deps, who, { installation: board.connectionId, number: board.settings.number });
  const allowed = new Set(current.repositories.map((r) => r.id));
  const repositories = board.settings.repositories.map((r) => r.id).filter((id) => allowed.has(id));
  if (!repositories.length) throw Error("project.denied");
  const { issues } = schema;
  return db.transaction(async (tx) => {
    const where = and(
      eq(configs.orgId, orgId),
      eq(configs.projectId, projectId),
      eq(configs.provider, TEAM_BOARD),
      eq(configs.remoteProject, current.id),
      eq(configs.connectionId, board.connectionId),
      eq(configs.state, RUNNING),
    );
    const [row] = await tx.select().from(configs).where(where).for("update");
    if (!row) throw Error("project.denied");
    if (resolve && row.leaseUntil && row.leaseUntil > new Date()) throw Error("project.stale");
    const scope = and(
      eq(links.orgId, orgId),
      eq(links.provider, TEAM_BOARD),
      eq(links.connectionId, board.connectionId),
      inArray(links.destination, repositories),
      sql`${links.base} ? 'descriptionConflict' and not (${links.base}->'descriptionConflict' ? 'choice')`,
    );
    const found = await tx
      .select({
        id: issues.id,
        number: issues.number,
        description: issues.description,
        revision: links.revision,
        base: links.base,
      })
      .from(links)
      .innerJoin(
        issues,
        and(
          eq(issues.orgId, orgId),
          eq(issues.id, links.taskId),
          eq(issues.projectId, projectId),
          eq(issues.restricted, true),
          sql`${issues.channelId} is null`,
        ),
      )
      .where(and(scope, resolve ? eq(issues.id, resolve.taskId) : undefined))
      .orderBy(issues.number)
      .limit(20);
    const conflicts = found.flatMap((task) => {
      const conflict = (task.base as BoardBase).descriptionConflict;
      if (!conflict || conflict.local !== boardText(task.description)) return [];
      return [
        {
          taskId: task.id,
          number: task.number,
          revision: task.revision,
          local: conflict.local,
          remote: conflict.remote,
        },
      ];
    });
    if (!resolve) return conflicts;
    const conflict = conflicts[0];
    if (!conflict || resolve.revision !== conflict.revision || resolve.description.length > DESCRIPTION_MAX)
      throw Error("project.stale");
    const changed = await tx
      .update(links)
      .set({
        base: sql`jsonb_set(${links.base}, '{descriptionConflict,choice}', to_jsonb(${boardText(resolve.description)}::text))`,
        revision: Bun.randomUUIDv7(),
      })
      .where(and(scope, eq(links.taskId, resolve.taskId), eq(links.revision, resolve.revision)))
      .returning({ id: links.taskId });
    if (changed.length !== 1) throw Error("project.stale");
    await wakeTeamBoard(tx, orgId, projectId);
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "github.team_board_resolve",
      target: { type: "issue_project", id: projectId },
      details: { taskId: resolve.taskId },
    });
    return [];
  });
}
