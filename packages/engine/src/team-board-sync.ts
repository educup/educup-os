import type { PubSub } from "@agenteschat/adapters";
import { and, asc, type Database, eq, inArray, isNull, schema, sql } from "@agenteschat/db";
import { ForbiddenError } from "./errors";
import { publishOrgEvent } from "./events";
import type { GitHubAppAccess } from "./git/github-call";
import { type BoardField, IssueRefused, type TeamGithub, teamGithub, type WrittenIssue } from "./git/team-board-github";
import { type Assignee, assigneesOf, setAssignees } from "./issue-assignees";
import { boardColumns, columnOf, topRank } from "./issue-columns";
import { type IssueFieldRow, optionOfLevel, type RemoteField, takeRemoteFields } from "./issue-fields";
import { sprintsAround, takeRemoteSprints, today } from "./issue-sprints";
import { alignTaskAudience, type IssueStatus, queueAfterDone } from "./issues";
import { enqueueIndex } from "./search";
import {
  issueRequestKey,
  type PublishRequest,
  RUNNING,
  TEAM_BOARD,
  type TeamBoardSettings,
  type TeamRepository,
  teamAudience,
} from "./team-board";
import { followComments, sendComments } from "./team-board-comments";
import { deadlineField, planPriorities, priorityField } from "./team-board-connect";
import {
  holdingChange,
  type PendingBoardChange,
  pendingBoardChanges,
  verifyBoardChange,
} from "./team-board-delegation";
import {
  assigneesToWrite,
  type BoardBase,
  type BoardIssue,
  type BoardTask,
  type BoardValues,
  criteriaOf,
  DUE,
  type Followed,
  issueBody,
  joined,
  labelsToWrite,
  mergeValues,
  NO_COMMENTS,
  PARENT,
  valuesOfIssue,
  valuesOfTask,
} from "./team-board-merge";

const {
  projectIntegrations: configs,
  taskExternalLinks: links,
  projectItemLinks: cards,
  projectSyncEvents: events,
  issues,
  issueCounters,
  issueProjects,
} = schema;

type Row = typeof configs.$inferSelect;
type Task = typeof issues.$inferSelect;
type Link = typeof links.$inferSelect;
type Sprint = typeof schema.issueSprints.$inferSelect;
type Column = Awaited<ReturnType<typeof boardColumns>>[number];

export interface TeamBoardDeps {
  db: Database;
  access: GitHubAppAccess;
  pubsub: PubSub;
  /**
   * How long GitHub's own project workflows get to react ("Item added → Todo") before the status chosen here is
   * written over theirs.
   */
  settleMs?: number;
}

const SETTLE_MS = 3000;
const LEASE_MINUTES = 10;
const PAGES_MAX = 40;
const PAGE = 50;
/** A finished task is read for this long after its last change; reopened later, it is an open issue again. */
const FINISHED_DAYS = 7;
const PUBLISH_BATCH = 20;
const PUBLISH_TRIES = 8;

const PENDING = ["queued", "creating", "attach"];
const FAILED = "failed";

interface Pass {
  delegation?: PendingBoardChange;
  deps: TeamBoardDeps;
  row: Row;
  s: TeamBoardSettings;
  gh: TeamGithub;
  columns: Column[];
  /** The project's sprints by GitHub's id of each; empty while its iteration field can't be read. */
  sprints: Map<string, Sprint>;
  /** The project's own fields by GitHub's id of each. */
  fields: Map<string, IssueFieldRow>;
  /** What of a card is compared besides its status and sprint; `issues` are the tasks here by their issue. */
  followed: Followed & { issues: Map<string, string> };
  /** GitHub account → person, only the ones who may see these tasks or see every task. */
  people: Map<string, string>;
  audience: string[];
  repositories: Map<string, TeamRepository>;
  /** Throws once the connection was paused, removed or taken by another pass. */
  held: () => Promise<void>;
  changed: Set<string>;
  counts: { created: number; updated: number; published: number; failed: number };
}

const denied = (): never => {
  throw Error("project.denied");
};
const scopeOf = (row: Row) => ({ orgId: row.orgId, provider: TEAM_BOARD, connectionId: row.connectionId });
const bound = (row: Row, t: typeof links | typeof cards | typeof events) =>
  and(eq(t.orgId, row.orgId), eq(t.provider, TEAM_BOARD), eq(t.connectionId, row.connectionId));
const itemKey = (resourceId: string) => `item:${resourceId}`;

/** Only a pending delegation pays for the extra checks. A pass can outlive both the grant and the requester.
 * Check each actual destination with GitHub, then the lease and both actors immediately before writing. */
function forTask(pass: Pass, task: Task, repository: TeamRepository | undefined, pending?: PendingBoardChange): Pass {
  if (!pending) return pass;
  const { row, s, deps } = pass;
  return {
    ...pass,
    delegation: pending,
    held: async () => {
      if (!repository?.private) throw new IssueRefused(403);
      const assignees = new Map<string, string>();
      for (const grant of pending.grants) {
        for (const [personId, id] of Object.entries(grant.assignments)) {
          const user = s.people[personId];
          if (!user?.login || user.id !== id || pass.people.get(id) !== personId) throw new IssueRefused(422);
          assignees.set(id, user.login);
        }
      }
      await pass.gh.verifyTarget(s.number, row.remoteProject, repository, assignees);
      await pass.held();
      try {
        await verifyBoardChange(deps.db, row, task, repository, pending);
      } catch (error) {
        if (error instanceof ForbiddenError) throw new IssueRefused(403);
        throw error;
      }
    },
  };
}

/** Never consume a concurrent edit. A conflict keeps its original authority until resolved. */
async function finishDelegation(pass: Pass, taskId: string, pending: PendingBoardChange | undefined, failed = false) {
  if (!pending) return;
  const { deps, row } = pass;
  const filter = holdingChange(row, taskId, pending);
  if (failed) await deps.db.update(events).set({ checkpoint: FAILED }).where(filter);
  else await deps.db.delete(events).where(filter);
  pass.changed.add(taskId);
}

/** One pass of each board that is due, at most `limit` at a time: a lease keeps two servers off the same board. */
export async function runTeamBoards(deps: TeamBoardDeps, limit = 4) {
  const { db, access } = deps;
  const result = { completed: 0, failed: 0 };
  if (!access.app()) return result;
  const due = and(
    eq(configs.provider, TEAM_BOARD),
    eq(configs.state, "active"),
    sql`(${configs.nextSync} is null or ${configs.nextSync} <= now())`,
    sql`(${configs.leaseUntil} is null or ${configs.leaseUntil} <= now())`,
    sql`exists (select 1 from ${issueProjects} p where p.id = ${configs.projectId} and p.archived_at is null)`,
  );
  const batch = await db
    .select()
    .from(configs)
    .where(due)
    .orderBy(sql`${configs.nextSync} asc nulls first`, asc(configs.projectId))
    .limit(limit);
  for (const candidate of batch) {
    const lease = Bun.randomUUIDv7();
    const own = and(
      eq(configs.orgId, candidate.orgId),
      eq(configs.provider, TEAM_BOARD),
      eq(configs.connectionId, candidate.connectionId),
      eq(configs.projectId, candidate.projectId),
    );
    // The far date is this pass's mark: anything earlier when it ends is a change that arrived meanwhile.
    const [row] = await db
      .update(configs)
      .set({
        lease,
        leaseUntil: sql`now() + ${LEASE_MINUTES} * interval '1 minute'`,
        nextSync: sql`now() + interval '1 day'`,
      })
      .where(and(due, own))
      .returning();
    if (!row) continue;
    const mine = and(own, eq(configs.lease, lease));
    try {
      const failed = await syncTeamBoard(deps, row, lease);
      await db
        .update(configs)
        .set({
          lease: null,
          leaseUntil: null,
          failures: 0,
          lastSuccess: new Date(),
          nextSync: sql`least(${configs.nextSync}, now() + ${failed ? 2 : 5} * interval '1 minute')`,
        })
        .where(mine);
      result.completed++;
    } catch (error) {
      const wait =
        error instanceof Error && "retryAfterMs" in error && typeof error.retryAfterMs === "number"
          ? error.retryAfterMs
          : 0;
      const backoff = 30_000 * 2 ** Math.min(row.failures, 6);
      await db
        .update(configs)
        .set({
          lease: null,
          leaseUntil: null,
          failures: row.failures + 1,
          nextSync: new Date(Date.now() + Math.max(wait, backoff)),
        })
        .where(mine);
      result.failed++;
    }
  }
  return result;
}

async function syncTeamBoard(deps: TeamBoardDeps, row: Row, lease: string) {
  const { db } = deps;
  const { orgId, projectId, connectionId, remoteProject } = row;
  const saved = row.settings as TeamBoardSettings;
  // Without its iteration field (deleted on GitHub since) a board follows everything but sprints.
  const s: TeamBoardSettings = { ...saved };
  const audience = await teamAudience(db, orgId, s.audience);
  // Nobody left to share it with is not "everyone": the board waits for someone to be named.
  if (!audience.length) return denied();
  const admins = await administratorsOf(db, orgId);
  const mayHold = new Set([...audience, ...admins]);
  const pass: Pass = {
    deps,
    row,
    s,
    gh: teamGithub(db, deps.access, { orgId, actorId: s.actorId, installation: connectionId }),
    columns: await boardColumns(db, orgId),
    sprints: new Map(),
    fields: new Map(),
    followed: { options: new Map(), deadline: null, issues: new Map() },
    people: new Map(Object.entries(s.people).flatMap(([id, p]) => (mayHold.has(id) ? [[p.id, id]] : []))),
    audience,
    repositories: new Map(s.repositories.map((r) => [r.id, r])),
    held: async () => {
      const [now] = await db
        .select({ lease: configs.lease, state: configs.state })
        .from(configs)
        .where(
          and(
            eq(configs.orgId, orgId),
            eq(configs.provider, TEAM_BOARD),
            eq(configs.connectionId, connectionId),
            eq(configs.projectId, projectId),
          ),
        );
      if (now?.lease !== lease || now.state !== RUNNING) denied();
    },
    changed: new Set(),
    counts: { created: 0, updated: 0, published: 0, failed: 0 },
  };
  try {
    // Who sees it first: nothing is read into a task before the right people, and only they, can open it.
    await alignTaskAudience(deps, orgId, projectId, audience);
    const { fields } = await pass.gh.board(s.number);
    const planned = await followSprints(pass, fields);
    await followFields(pass, fields);
    await makeRequestedIssues(pass);
    await sendComments(pass);
    const seen = new Set<string>();
    // The open work, and what the sprint going on and the one before it already finished: a sprint is read whole.
    for (const filter of ["is:issue is:open", ...(planned ? [`is:issue is:closed ${planned}`] : [])]) {
      let cursor: string | undefined;
      for (let page = 0; page < PAGES_MAX; page++) {
        const { issues: found, next } = await pass.gh.find(filter, s.number, remoteProject, cursor);
        await reconcile(pass, found, true);
        for (const i of found) seen.add(i.id);
        if (!next) break;
        if (page === PAGES_MAX - 1) throw Error("project.cursor");
        cursor = next;
      }
    }
    await reconcileLinked(pass, seen);
  } finally {
    if (pass.changed.size)
      await publishOrgEvent(deps.pubsub, {
        type: "org.broadcast",
        orgId,
        event: { type: "issue.audience", issueId: [...pass.changed][0] ?? projectId },
      }).catch(() => {});
  }
  return pass.counts.failed;
}

/**
 * The project's sprints as GitHub has them now, before any task is compared by them. Answers GitHub's filter for the
 * cards of the current sprint and the one before it.
 */
async function followSprints(pass: Pass, fields: BoardField[]) {
  const { deps, row, s } = pass;
  if (!s.sprint) return null;
  const field = fields.find((f) => f.id === s.sprint?.id);
  if (field?.dataType !== "ITERATION") {
    s.sprint = undefined;
    return null;
  }
  await pass.held();
  const { byRemote, changed } = await deps.db.transaction(async (tx) => {
    const taken = await takeRemoteSprints(tx, row.orgId, row.projectId, field.iterations);
    // Its tasks have none now, as their cards there: nothing was taken off here, so nothing is to be written.
    if (taken.gone.length)
      await tx
        .update(links)
        .set({ base: sql`${links.base} - 'sprint'` })
        .where(and(bound(row, links), inArray(sql`${links.base}->>'sprint'`, taken.gone)));
    return taken;
  });
  pass.sprints = byRemote;
  if (changed) await projectsChanged(pass);
  // GitHub's filter names a field by its name in small letters, its spaces as hyphens.
  const name = field.name.trim().toLowerCase().replace(/\s+/g, "-");
  return /^[\p{L}\p{N}_-]+$/u.test(name) ? `${name}:@current,@previous` : null;
}

const projectsChanged = ({ deps, row }: Pass) =>
  publishOrgEvent(deps.pubsub, {
    type: "org.broadcast",
    orgId: row.orgId,
    event: { type: "issue.projects" },
  }).catch(() => {});

/** GitHub's names of a color as ours. */
const COLORS: Record<string, string> = {
  GRAY: "graphite",
  BLUE: "sky",
  GREEN: "green",
  YELLOW: "amber",
  ORANGE: "#e8730c",
  RED: "#d1242f",
  PINK: "#d6409f",
  PURPLE: "violet",
};

/**
 * The project's own fields as GitHub has them now: its priority scale, every other single choice, and the labels of its
 * repositories. Of its status, the board's columns here, only each column's color. Which date is the due date and which issues are tasks here go with them.
 */
async function followFields(pass: Pass, fields: BoardField[]) {
  const { deps, row, s, followed } = pass;
  const priority = fields.find((f) => f.id === s.priority?.id) ?? priorityField(fields);
  const chosen = new Map([
    ...Object.entries(s.priority?.options ?? {}).map(([level, id]) => [id, level] as const),
    ...Object.entries(s.priority?.aliases ?? {}),
  ]);
  const wanted = fields.filter((f) => f.dataType === "SINGLE_SELECT" && f.id !== s.status.id);
  const colored = (o: BoardField["options"][number]) => ({
    id: o.id,
    name: o.name,
    color: COLORS[o.color ?? ""] ?? "graphite",
  });
  // Several statuses can be one column here: the first one's color.
  const columns = new Map<string, ReturnType<typeof colored>>();
  for (const o of fields.find((f) => f.id === s.status.id)?.options ?? []) {
    const id = s.status.options[o.id];
    if (id && !columns.has(id)) columns.set(id, { ...colored(o), id });
  }
  const labels = await pass.gh.labels(s.repositories.map((r) => r.id));
  const remote: RemoteField[] = [
    ...wanted.map(
      (f): RemoteField =>
        f.id === priority?.id
          ? {
              id: f.id,
              kind: "priority",
              name: f.name,
              options: planPriorities(f.options).map((o) => ({
                ...colored(o),
                level: (chosen.get(o.id) as typeof o.priority | undefined) ?? o.priority,
              })),
            }
          : { id: f.id, kind: "select", name: f.name, options: f.options.map(colored) },
    ),
    {
      id: "labels",
      kind: "labels",
      name: "Labels",
      options: labels.map((l) => ({ id: l.name.toLowerCase(), name: l.name, color: `#${l.color.toLowerCase()}` })),
    },
    ...(columns.size > 0
      ? [{ id: s.status.id, kind: "status" as const, name: "Status", options: [...columns.values()] }]
      : []),
  ];
  await pass.held();
  const { byRemote, changed } = await deps.db.transaction(async (tx) => {
    const taken = await takeRemoteFields(tx, row.orgId, row.projectId, remote);
    // As with a sprint that is gone: nobody took it off here, so nothing is to be written if it comes back.
    for (const id of taken.gone)
      await tx
        .update(links)
        .set({ base: sql`${links.base} #- ${`{fields,${id}}`}::text[]` })
        .where(bound(row, links));
    return taken;
  });
  pass.fields = byRemote;
  if (changed) await projectsChanged(pass);
  followed.options = new Map(
    [...byRemote].flatMap(([id, f]) =>
      f.kind === "labels" || f.kind === "status" ? [] : [[id, new Set(f.options.map((o) => o.id))]],
    ),
  );
  followed.deadline = deadlineField(fields)?.id ?? null;
  const known = await deps.db
    .select({ issue: links.resourceId, task: links.taskId })
    .from(links)
    .innerJoin(issues, and(eq(issues.id, links.taskId), eq(issues.projectId, row.projectId)))
    .where(bound(row, links));
  followed.issues = new Map(known.map((k) => [k.issue, k.task]));
}

async function administratorsOf(db: Database, orgId: string) {
  const { membersWhoMaySql } = await import("./permissions");
  const { rowsOf } = await import("@agenteschat/db");
  const rows = rowsOf<{ user_id: string }>(await db.execute(membersWhoMaySql(sql`${orgId}::uuid`, "administrator")));
  return rows.map((r) => r.user_id);
}

/** The tasks here whose issue wasn't in the open ones: closed on GitHub, or finished here a short while ago. */
async function reconcileLinked(pass: Pass, seen: Set<string>) {
  const { row, deps } = pass;
  const rest = await deps.db
    .select({ itemId: cards.itemId, resourceId: cards.resourceId })
    .from(cards)
    .innerJoin(links, and(bound(row, links), eq(links.resourceId, cards.resourceId)))
    .innerJoin(issues, and(eq(issues.id, links.taskId), eq(issues.projectId, row.projectId)))
    .where(
      and(
        bound(row, cards),
        eq(cards.remoteProject, row.remoteProject),
        sql`(${issues.status} not in ('done', 'canceled') or ${issues.updatedAt} > now() - ${FINISHED_DAYS} * interval '1 day')`,
      ),
    )
    .orderBy(asc(cards.resourceId));
  const ids = rest.filter((r) => !seen.has(r.resourceId)).map((r) => r.itemId);
  for (let at = 0; at < ids.length; at += PAGE)
    await reconcile(pass, await pass.gh.items(ids.slice(at, at + PAGE), row.remoteProject), false);
}

async function reconcile(pass: Pass, page: BoardIssue[], importing: boolean) {
  const { row, deps } = pass;
  const { db } = deps;
  const found = page.filter((i) => pass.repositories.get(i.repository.id)?.name === i.repository.name);
  if (!found.length) return;
  const ids = found.map((i) => i.id);
  const linked = await db
    .select({ link: links, task: issues })
    .from(links)
    .leftJoin(issues, and(eq(issues.id, links.taskId), eq(issues.orgId, row.orgId)))
    .where(and(bound(row, links), inArray(links.resourceId, ids)));
  const byIssue = new Map(linked.map((l) => [l.link.resourceId, l]));
  const known = await db
    .select({ id: cards.resourceId })
    .from(cards)
    .where(and(bound(row, cards), eq(cards.remoteProject, row.remoteProject), inArray(cards.resourceId, ids)));
  const met = new Set(known.map((k) => k.id));
  const assignees = await assigneesOf(
    db,
    linked.flatMap((l) => (l.task ? [l.task.id] : [])),
  );
  const pending = await pendingBoardChanges(
    db,
    row,
    linked.flatMap((l) => (l.task ? [l.task.id] : [])),
  );
  // A partially attached issue can already be in GitHub's open-items query. Only its
  // publication may consume the grant until it has finished applying the requested fields.
  const attaching = new Set(
    pending.size
      ? (
          await db
            .select({ key: events.delivery })
            .from(events)
            .where(
              and(
                bound(row, events),
                inArray(events.delivery, [...pending.keys()].map(issueRequestKey)),
                sql`${events.checkpoint} is distinct from 'done'`,
              ),
            )
        ).map((e) => e.key)
      : [],
  );
  for (const [at, issue] of found.entries()) {
    const at0 = byIssue.get(issue.id);
    if (at0?.task && attaching.has(issueRequestKey(at0.task.id))) continue;
    // Deleted here, its card is still remembered: an issue doesn't bring its task back.
    if (!at0 && (met.has(issue.id) || !importing || issue.archived)) continue;
    // Moved to another project, or shared wider by hand: no longer this board's.
    if (at0 && (at0.task?.projectId !== row.projectId || !at0.task.restricted || at0.task.channelId)) continue;
    await pass.held();
    try {
      if (at0?.task) {
        const task = at0.task;
        const grant = pending.get(task.id);
        const scoped = forTask(pass, task, pass.repositories.get(issue.repository.id), grant);
        const agreed = await reconcileOne(scoped, issue, at0.link, task, assignees.get(task.id) ?? []);
        if (agreed) await finishDelegation(pass, task.id, grant);
      } else await importIssue(pass, issue, at);
      const task = at0?.task?.id ?? pass.followed.issues.get(issue.id);
      if (task) await followComments(pass, issue, task);
      await settled(pass, issue.id);
    } catch (error) {
      if (!(error instanceof IssueRefused)) throw error;
      pass.counts.failed++;
      if (at0?.task) await finishDelegation(pass, at0.task.id, pending.get(at0.task.id), true);
      await failed(pass, itemKey(issue.id), issue.id);
    }
  }
}

/** What went wrong with one issue shows on its task ("sync failed") until a pass gets through. */
async function failed({ deps, row, s }: Pass, delivery: string, resourceId: string) {
  await deps.db
    .insert(events)
    .values({
      ...scopeOf(row),
      delivery,
      resourceId,
      actorId: s.actorId,
      origin: "local",
      checkpoint: FAILED,
      attempts: 1,
    })
    .onConflictDoUpdate({
      target: [events.orgId, events.provider, events.connectionId, events.delivery],
      set: { checkpoint: FAILED, attempts: sql`${events.attempts} + 1` },
    });
}
async function settled({ deps, row }: Pass, resourceId: string) {
  await deps.db.delete(events).where(and(bound(row, events), eq(events.delivery, itemKey(resourceId))));
}

function taskValues(pass: Pass, task: Task, assignees: Assignee[]): BoardTask {
  const sprint = remoteSprintOf(pass, task.sprintId);
  return {
    title: task.title,
    description: task.description,
    criteria: task.criteria,
    column: columnOf(pass.columns, task)?.id ?? "",
    fields: fieldsOfTask(pass, task),
    labels: task.labels,
    ...(sprint !== undefined ? { sprint } : {}),
    people: assignees.filter((a) => a.type === "person").map((a) => a.id),
  };
}
/** What a task has in the followed fields, as `valuesOfIssue` says a card's. */
function fieldsOfTask({ fields, followed }: Pass, task: Task) {
  const values: Record<string, string> = {};
  for (const [id, options] of followed.options) {
    const option = task.fieldValues[fields.get(id)?.id ?? ""] ?? "";
    values[id] = options.has(option) ? option : "";
  }
  if (followed.deadline) values[DUE] = task.dueDate ?? "";
  // A parent with no issue yet waits for it.
  const parent = task.parentIssueId ? [...followed.issues].find(([, id]) => id === task.parentIssueId)?.[0] : "";
  if (parent !== undefined) values[PARENT] = parent;
  return values;
}
/** GitHub's id of a task's sprint, "" for none; undefined for one GitHub doesn't have. */
const remoteSprintOf = ({ sprints }: Pass, id: string | null) =>
  id ? [...sprints].find(([, sprint]) => sprint.id === id)?.[0] : "";
/** An issue read as a task would say it, without what isn't here: a column deleted since, a sprint made since. */
function remoteValues(pass: Pass, issue: BoardIssue, base?: BoardBase) {
  const values = valuesOfIssue(issue, pass.s, pass.people, base, pass.followed);
  if (values.column && !pass.columns.some((c) => c.id === values.column)) delete values.column;
  if (values.sprint && !pass.sprints.has(values.sprint)) delete values.sprint;
  return values;
}

const optionOf = (s: TeamBoardSettings, column: string) =>
  Object.entries(s.status.options).find(([, id]) => id === column)?.[0];
const finished = (stage: IssueStatus | undefined) => stage === "done" || stage === "canceled";

async function reconcileOne(pass: Pass, issue: BoardIssue, link: Link, task: Task, assignees: Assignee[]) {
  const { s, people } = pass;
  const base = link.base as BoardBase;
  // Someone GitHub took on after all may be assigned again.
  const unassignable = base.unassignable?.filter((id) => !issue.assignees?.some((a) => people.get(a.id) === id));
  const from: BoardBase = { ...base, ...(unassignable?.length ? { unassignable } : { unassignable: undefined }) };
  const local = valuesOfTask(taskValues(pass, task, assignees), s, people, from);
  // A column deleted here since: its cards are wherever the board put them, never moved back.
  const remote = remoteValues(pass, issue, from);
  if (pass.delegation) {
    // A truncated or temporarily unavailable field cannot be acknowledged. Otherwise its later
    // publication would run as the connection owner after the delegation was already consumed.
    await pass.held();
    for (const { changes } of pass.delegation.grants) {
      const keys = Object.keys(changes);
      if (
        (changes.column &&
          (!local.column || !remote.column || !(local.column === s.status.notPlanned || optionOf(s, local.column)))) ||
        (changes.sprint && (local.sprint === undefined || remote.sprint === undefined)) ||
        (changes.assignees &&
          (!remote.people || from.unassignable?.some((id) => assignees.some((a) => a.id === id)))) ||
        (changes.labels && !remote.labels) ||
        ((changes.description || changes.criteria || keys.some((k) => k.startsWith("criterion:"))) &&
          remote.description === undefined) ||
        ((changes.fields || changes.priority || changes.dueDate || keys.some((k) => k.startsWith("field:"))) &&
          !remote.fields)
      )
        throw new IssueRefused(422);
    }
  }
  const plan = mergeValues(from, local, remote, (c) => c === s.status.notPlanned || !!optionOf(s, c));
  let next: BoardBase = plan.agreed;
  if (Object.keys(plan.outbound).length) {
    const refused = await write(pass, issue, plan.outbound, { ...local, ...plan.inbound });
    next = joined(next, plan.outbound);
    if (refused.length) {
      next.unassignable = [...new Set([...(next.unassignable ?? []), ...refused])];
      next.people = (next.people ?? []).filter((id) => !refused.includes(id));
    }
    pass.counts.updated++;
  }
  const inbound = Object.keys(plan.inbound).length > 0;
  if (!inbound && JSON.stringify(next) === JSON.stringify(base)) return !next.descriptionConflict;
  const saved = await applyInbound(pass, issue, link, task, plan.inbound, next, assignees);
  if (!!base.descriptionConflict !== !!next.descriptionConflict) pass.changed.add(task.id);
  if (inbound && saved) {
    pass.changed.add(task.id);
    pass.counts.updated++;
  }
  return !next.descriptionConflict;
}

/** Sends one issue's changes: its own fields in a single request, then the project's. Answers who can't be assigned. */
async function write(pass: Pass, issue: BoardIssue, out: Partial<BoardValues>, local: BoardValues) {
  const { gh, s, people, row } = pass;
  const change: Parameters<TeamGithub["update"]>[2] = {};
  if (out.title !== undefined) change.title = out.title;
  if (out.description !== undefined || out.criteria !== undefined)
    change.body = issueBody(out.description ?? local.description ?? "", out.criteria ?? local.criteria ?? "[]");
  if (out.labels) change.labels = labelsToWrite(out.labels, issue.labels ?? []);
  if (out.people) change.assignees = assigneesToWrite(out.people, issue.assignees ?? [], s, people);
  const stage = pass.columns.find((c) => c.id === out.column)?.stage;
  if (stage) {
    if (finished(stage)) {
      const notPlanned = stage === "canceled";
      if (!issue.closed || issue.notPlanned !== notPlanned) {
        change.state = "closed";
        change.state_reason = notPlanned ? "not_planned" : "completed";
      }
    } else if (issue.closed) {
      change.state = "open";
      change.state_reason = "reopened";
    }
  }
  let refused: string[] = [];
  if (Object.keys(change).length) {
    await pass.held();
    const saved = await sendChange(pass, issue, change);
    if (change.assignees) refused = notAssigned(pass, out.people ?? [], saved);
    if (pass.delegation && refused.length) throw new IssueRefused(422);
  }
  const option = out.column && out.column !== s.status.notPlanned ? optionOf(s, out.column) : undefined;
  if (option) {
    // Closing or reopening wakes the project's own workflow, which sets a status too: this one is written last.
    if (change.state) await settle(pass);
    await pass.held();
    await gh.setField(row.remoteProject, issue.itemId, s.status.id, { singleSelectOptionId: option });
  }
  await writeFields(pass, issue.itemId, issue.id, out.fields ?? {}, issue.parent);
  if (out.sprint !== undefined && s.sprint) await writeSprint(pass, issue.itemId, s.sprint.id, out.sprint);
  return refused;
}

/** The card's own fields, its due date and what it is a sub-issue of. */
async function writeFields(
  pass: Pass,
  itemId: string,
  issueId: string,
  fields: Record<string, string>,
  parent: string | null,
) {
  const { gh, row, followed } = pass;
  for (const [key, value] of Object.entries(fields)) {
    if (pass.delegation) await pass.held();
    if (key === PARENT) {
      await gh.setParent(issueId, value || null, parent);
      continue;
    }
    const field = key === DUE ? followed.deadline : key;
    if (!field) continue;
    if (!value) await gh.clearField(row.remoteProject, itemId, field);
    else
      await gh.setField(
        row.remoteProject,
        itemId,
        field,
        key === DUE ? { date: value } : { singleSelectOptionId: value },
      );
  }
}

async function writeSprint(pass: Pass, itemId: string, fieldId: string, iterationId: string) {
  const { gh, row } = pass;
  if (pass.delegation) await pass.held();
  return iterationId
    ? gh.setField(row.remoteProject, itemId, fieldId, { iterationId })
    : gh.clearField(row.remoteProject, itemId, fieldId);
}

/** An assignee without access to the repository can make GitHub refuse the whole change: the rest still goes. */
async function sendChange(pass: Pass, issue: BoardIssue, change: Parameters<TeamGithub["update"]>[2]) {
  try {
    return await pass.gh.update(issue.repository.name, issue.number, change);
  } catch (error) {
    if (pass.delegation || !(error instanceof IssueRefused) || error.status !== 422 || !change.assignees) throw error;
    const now = new Set(issue.assignees?.map((a) => a.login));
    return pass.gh.update(issue.repository.name, issue.number, {
      ...change,
      assignees: change.assignees.filter((login) => now.has(login)),
    });
  }
}
const notAssigned = ({ s }: Pass, wanted: string[], saved: WrittenIssue) => {
  const got = new Set(saved.assignees.map((a) => a.node_id));
  return wanted.filter((id) => !got.has(s.people[id]?.id ?? ""));
};
const settle = ({ deps }: Pass) => Bun.sleep(deps.settleMs ?? SETTLE_MS);

/** The task's columns for what GitHub says. */
function taskChanges(pass: Pass, values: Partial<BoardValues>, current?: Task) {
  const set: Partial<typeof issues.$inferInsert> = {};
  if (values.title) set.title = values.title;
  if (values.description !== undefined) set.description = values.description;
  if (values.criteria !== undefined) set.criteria = criteriaOf(values.criteria, current?.criteria ?? []) as never;
  if (values.fields) {
    const chosen = { ...current?.fieldValues };
    for (const [key, value] of Object.entries(values.fields)) {
      if (key === DUE) set.dueDate = value || null;
      if (key === PARENT) set.parentIssueId = pass.followed.issues.get(value) ?? null;
      const field = pass.fields.get(key);
      if (!field) continue;
      if (value) chosen[field.id] = value;
      else delete chosen[field.id];
      if (field.kind === "priority") set.priority = field.options.find((o) => o.id === value)?.level ?? "normal";
    }
    set.fieldValues = chosen;
  }
  if (values.sprint !== undefined) set.sprintId = pass.sprints.get(values.sprint)?.id ?? null;
  const column = values.column && pass.columns.find((c) => c.id === values.column);
  if (column) {
    set.columnId = column.id;
    set.status = column.stage;
    set.boardRank = topRank();
  }
  if (values.labels) {
    // A label GitHub can't be asked about (its list came cut short) isn't here: `labels` is then absent.
    set.labels = values.labels;
  }
  return set;
}

async function applyInbound(
  pass: Pass,
  issue: BoardIssue,
  link: Link,
  task: Task,
  inbound: Partial<BoardValues>,
  next: BoardBase,
  assignees: Assignee[],
) {
  const { deps, row, people } = pass;
  return deps.db.transaction(async (tx) => {
    const [now] = await tx
      .select()
      .from(issues)
      .where(and(eq(issues.id, task.id), eq(issues.orgId, row.orgId)))
      .for("update");
    if (!now) return false;
    const where = and(bound(row, links), eq(links.resourceId, link.resourceId), eq(links.taskId, task.id));
    const save = (base: BoardBase) =>
      tx.update(links).set({ base, revision: Bun.randomUUIDv7(), destination: issue.repository.id }).where(where);
    // Changed here while GitHub was being read: what was sent is agreed, the rest is merged again by the next pass.
    const moved = now.updatedAt.getTime() !== task.updatedAt.getTime() || now.projectId !== row.projectId;
    if (moved || !Object.keys(inbound).length) {
      await save(next);
      return false;
    }
    const { people: who, ...fields } = inbound;
    const [updated] = await tx
      .update(issues)
      .set({ ...taskChanges(pass, fields, now), updatedAt: new Date() })
      .where(eq(issues.id, task.id))
      .returning();
    if (!updated) return false;
    if (who) {
      const mapped = new Set(people.values());
      const kept = assignees.filter((a) => a.type === "agent" || !mapped.has(a.id) || who.includes(a.id));
      const added = who.filter((id) => !kept.some((a) => a.type === "person" && a.id === id));
      await setAssignees(tx, updated, [...kept, ...added.map((id) => ({ type: "person" as const, id }))]);
    }
    if (updated.status !== now.status) await queueAfterDone(tx, updated);
    await enqueueIndex(tx, { orgId: row.orgId, kind: "issue", sourceId: task.id });
    await save(joined(next, inbound));
    return true;
  });
}

async function nextNumber(tx: Parameters<Parameters<Database["transaction"]>[0]>[0], orgId: string) {
  const [counter] = await tx
    .insert(issueCounters)
    .values({ orgId, last: 1 })
    .onConflictDoUpdate({ target: issueCounters.orgId, set: { last: sql`${issueCounters.last} + 1` } })
    .returning();
  if (!counter) throw Error("project.counter");
  return counter.last;
}

async function importIssue(pass: Pass, issue: BoardIssue, at: number) {
  const { deps, row, s, people, audience } = pass;
  const { orgId, projectId, remoteProject } = row;
  const values = remoteValues(pass, issue);
  if (!values.title) return;
  // Closed, and its card never moved to a finished column: it would come in as open work.
  if (issue.closed && !finished(pass.columns.find((c) => c.id === values.column)?.stage)) return;
  await deps.db.transaction(async (tx) => {
    // A task someone linked to this issue by hand keeps it: two tasks never follow one issue.
    const [taken] = await tx
      .select({ id: issues.id })
      .from(issues)
      .where(and(eq(issues.orgId, orgId), sql`lower(${issues.githubUrl}) = ${issue.url.toLowerCase()}`));
    if (taken) return;
    const id = Bun.randomUUIDv7();
    const author = issue.author ? people.get(issue.author) : undefined;
    const { people: who = [], ...fields } = values;
    const [task] = await tx
      .insert(issues)
      .values({
        title: issue.title,
        ...taskChanges(pass, fields),
        id,
        orgId,
        projectId,
        number: await nextNumber(tx, orgId),
        // GitHub's own order, top first.
        boardRank: topRank() + at,
        githubUrl: issue.url,
        restricted: true,
        audienceUserIds: audience,
        source: { type: "webhook", provider: "github" },
        createdByType: "person",
        createdById: author ?? s.actorId,
        // Finished when it was, not on the day it came in.
        ...(issue.closed && issue.closedAt ? { updatedAt: new Date(issue.closedAt) } : {}),
      })
      .returning();
    if (!task) throw Error("project.insert");
    await setAssignees(
      tx,
      task,
      who.map((person) => ({ type: "person" as const, id: person })),
    );
    await tx.insert(links).values({
      ...scopeOf(row),
      resourceId: issue.id,
      taskId: id,
      destination: issue.repository.id,
      base: { ...values },
      revision: id,
    });
    await rememberCard(tx, row, issue.itemId, issue.id, remoteProject);
    await enqueueIndex(tx, { orgId, kind: "issue", sourceId: id });
    pass.followed.issues.set(issue.id, id);
    pass.changed.add(id);
    pass.counts.created++;
  });
}

const rememberCard = (
  tx: Pick<Database, "insert">,
  row: Row,
  itemId: string,
  resourceId: string,
  remoteProject: string,
) =>
  tx
    .insert(cards)
    .values({ ...scopeOf(row), remoteProject, itemId, resourceId, fields: {} })
    .onConflictDoUpdate({
      target: [cards.orgId, cards.provider, cards.connectionId, cards.remoteProject, cards.itemId],
      set: { resourceId },
    });

/** The tasks waiting for their issue, oldest first. One that can't be made is tried again by later passes. */
async function makeRequestedIssues(pass: Pass) {
  const { deps, row } = pass;
  const waiting = await deps.db
    .select()
    .from(events)
    .where(
      and(
        bound(row, events),
        sql`${events.delivery} like 'publish:%'`,
        inArray(events.checkpoint, [...PENDING, FAILED]),
        sql`${events.conflict}->>'projectId' = ${row.projectId}`,
        sql`${events.attempts} < ${PUBLISH_TRIES}`,
        sql`(${events.retryAt} is null or ${events.retryAt} <= now())`,
      ),
    )
    .orderBy(asc(events.createdAt))
    .limit(PUBLISH_BATCH);
  for (const event of waiting) {
    const taskId = event.delivery.slice(issueRequestKey("").length);
    const [task] = await deps.db
      .select()
      .from(issues)
      .where(
        and(
          eq(issues.orgId, row.orgId),
          eq(issues.id, taskId),
          eq(issues.projectId, row.projectId),
          eq(issues.restricted, true),
          isNull(issues.channelId),
        ),
      );
    const where = and(bound(row, events), eq(events.delivery, event.delivery));
    // Deleted or moved away before its issue existed: there is nothing left to publish.
    if (!task) {
      await deps.db.delete(events).where(where);
      continue;
    }
    await pass.held();
    const request = event.conflict as PublishRequest;
    // Read all local values before checking the delegation. A new assignment made after
    // this point must wait for the next pass, under its own grant.
    const assignees = (await assigneesOf(deps.db, [task.id])).get(task.id) ?? [];
    const pending = (await pendingBoardChanges(deps.db, row, [taskId])).get(taskId);
    const scoped = forTask(pass, task, pass.repositories.get(request.repository), pending);
    try {
      const confirmed = await makeIssue(scoped, task, request, where, assignees);
      if (!confirmed && pending) pass.counts.failed++;
      await finishDelegation(pass, taskId, pending, !confirmed);
      pass.counts.published++;
      pass.changed.add(task.id);
    } catch (error) {
      if (!(error instanceof IssueRefused)) throw error;
      pass.counts.failed++;
      await finishDelegation(pass, taskId, pending, true);
      await deps.db
        .update(events)
        .set({
          checkpoint: FAILED,
          attempts: sql`${events.attempts} + 1`,
          retryAt: new Date(Date.now() + 60_000 * 2 ** Math.min(event.attempts, 6)),
        })
        .where(where);
    }
  }
}

async function makeIssue(
  pass: Pass,
  task: Task,
  request: PublishRequest,
  event: ReturnType<typeof and>,
  assignees: Assignee[],
) {
  const { deps, row, s, people, gh } = pass;
  const { db } = deps;
  const { orgId, remoteProject } = row;
  const repository = pass.repositories.get(request.repository);
  if (!repository) throw new IssueRefused(404);
  if (pass.delegation) await pass.held();
  // Made before the project's own scale was known here: the option its priority reads as.
  const scale = [...pass.fields.values()].find((f) => f.kind === "priority");
  const option = scale && task.createdAt < scale.createdAt && optionOfLevel(scale, task.priority);
  if (option && !task.fieldValues[scale.id]) {
    task.fieldValues = { ...task.fieldValues, [scale.id]: option.id };
    await db
      .update(issues)
      .set({ fieldValues: task.fieldValues })
      .where(and(eq(issues.orgId, orgId), eq(issues.id, task.id)));
  }
  const values = valuesOfTask(taskValues(pass, task, assignees), s, people);
  if (pass.delegation) {
    if (task.sprintId && !values.sprint) throw new IssueRefused(422);
    if (
      pass.delegation.grants.some((g) => g.changes.column) &&
      (!values.column || !(values.column === s.status.notPlanned || optionOf(s, values.column)))
    )
      throw new IssueRefused(422);
  }
  const [prior] = await db
    .select()
    .from(links)
    .where(and(bound(row, links), eq(links.taskId, task.id)));
  let issueId = prior?.resourceId;
  let issueNumber = request.issueNumber;
  let base = (prior?.base ?? {}) as BoardBase;
  if (!issueId) {
    if (task.githubUrl) throw new IssueRefused(422);
    const logins = assigneesToWrite(values.people ?? [], [], s, people);
    const body = issueBody(values.description ?? "", values.criteria ?? "[]");
    // Asked before and never answered: the issue may exist. Look for it before asking for a second one.
    const matches = request.since
      ? (await gh.mine(repository.name, request.since)).filter(
          (i) => i.title === values.title && (i.body ?? "").trim() === body.trim(),
        )
      : [];
    let made = matches[0];
    if (made) {
      const [other] = await db
        .select({ id: links.taskId })
        .from(links)
        .where(and(bound(row, links), eq(links.resourceId, made.node_id)));
      if (other) made = undefined;
    }
    if (!made) {
      // No second create on an unknown result. A later pass can recover the unique matching issue.
      if (pass.delegation && request.since) throw new IssueRefused(409);
      if (pass.delegation) await pass.held();
      await db
        .update(events)
        .set({ checkpoint: "creating", conflict: { ...request, since: new Date().toISOString() } })
        .where(event);
      const issue = { title: values.title, body, labels: values.labels };
      made = await gh.create(repository.name, { ...issue, assignees: logins }).catch((error) => {
        if (!pass.delegation && error instanceof IssueRefused && error.status === 422 && logins.length)
          return gh.create(repository.name, issue);
        throw error;
      });
    }
    if (pass.delegation && matches.length > 1) throw new IssueRefused(409);
    const { node_id, html_url } = made;
    const refused = notAssigned(pass, values.people ?? [], made);
    base = {
      title: values.title,
      description: values.description,
      criteria: values.criteria,
      labels: values.labels,
      people: (values.people ?? []).filter((id) => !refused.includes(id)),
      ...(refused.length && !pass.delegation ? { unassignable: refused } : {}),
    };
    issueId = node_id;
    issueNumber = made.number;
    await db.transaction(async (tx) => {
      await tx.insert(links).values({
        ...scopeOf(row),
        resourceId: node_id,
        taskId: task.id,
        destination: repository.id,
        base,
        revision: Bun.randomUUIDv7(),
        // Made just now: whatever is said there from here on is news.
        comments: NO_COMMENTS,
      });
      // Its last change stays when it was: someone may be editing it right now.
      await tx
        .update(issues)
        .set({ githubUrl: html_url })
        .where(and(eq(issues.orgId, orgId), eq(issues.id, task.id)));
      await tx
        .update(events)
        .set({ checkpoint: "attach", resourceId: node_id, conflict: { ...request, issueNumber } })
        .where(event);
    });
  }
  if (pass.delegation) await pass.held();
  const itemId = await gh.attach(remoteProject, issueId);
  await rememberCard(db, row, itemId, issueId, remoteProject);
  // "Item added" workflows set a status of their own first.
  await settle(pass);
  const status = optionOf(s, values.column ?? "");
  if (pass.delegation && finished(task.status)) {
    if (!issueNumber || !Number.isSafeInteger(issueNumber) || issueNumber <= 0) throw new IssueRefused(422);
    await pass.held();
    await gh.update(repository.name, issueNumber, {
      state: "closed",
      state_reason: task.status === "done" ? "completed" : "not_planned",
    });
    await settle(pass);
  }
  if (status) {
    if (pass.delegation) await pass.held();
    await gh.setField(remoteProject, itemId, s.status.id, { singleSelectOptionId: status });
  }
  const { [PARENT]: parent, ...others } = values.fields ?? {};
  const own = Object.fromEntries(Object.entries(others).filter(([, value]) => value));
  await writeFields(pass, itemId, issueId, own, null);
  if (parent) {
    if (pass.delegation) await pass.held();
    // Refused (too deep a tree): the issue is made all the same, and the next pass says so on the task.
    const under = await gh.setParent(issueId, parent, null).then(
      () => true,
      (error) => {
        if (error instanceof IssueRefused) return false;
        throw error;
      },
    );
    if (under) own[PARENT] = parent;
  }
  pass.followed.issues.set(issueId, task.id);
  let { sprint } = values;
  if (sprint === "" && !request.unplanned && !s.sprint?.skip.includes(values.column ?? "")) {
    const current = sprintsAround([...pass.sprints.values()], today()).current;
    // Unless someone planned it meanwhile: the next pass takes that to GitHub.
    if (current?.externalId) {
      sprint = current.externalId;
      await db
        .update(issues)
        .set({ sprintId: current.id })
        .where(and(eq(issues.orgId, orgId), eq(issues.id, task.id), isNull(issues.sprintId)));
    }
  }
  if (s.sprint && sprint) await writeSprint(pass, itemId, s.sprint.id, sprint);
  await db
    .update(links)
    .set({
      base: {
        ...base,
        ...(status ? { column: values.column } : {}),
        fields: own,
        ...(sprint !== undefined ? { sprint } : {}),
      },
    })
    .where(and(bound(row, links), eq(links.resourceId, issueId)));
  await db.update(events).set({ checkpoint: "done", retryAt: null }).where(event);
  // GitHub can silently drop an assignee. The title or body may also have changed here
  // while attachment was interrupted. Reconcile them under the original authorization.
  return (
    base.title === values.title &&
    base.description === values.description &&
    base.criteria === values.criteria &&
    JSON.stringify(base.labels ?? []) === JSON.stringify(values.labels ?? []) &&
    JSON.stringify(base.people ?? []) === JSON.stringify(values.people ?? [])
  );
}
