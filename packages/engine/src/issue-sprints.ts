import { and, asc, type Database, type Executor, eq, inArray, notInArray, schema, sql } from "@agenteschat/db";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishOrgEvent } from "./events";
import { fieldRefs, type ProjectField, statusColors } from "./issue-fields";
import type { ProjectDeps } from "./issue-projects";
import { can, requireActiveMembership } from "./organizations";
import { TEAM_BOARD, type TeamBoardSettings, teamAudience, teamBoardOf } from "./team-board";

/**
 * A project's sprints (ADR 0326): stretches of days, one after another, that its tasks are planned in. A project's own
 * are written here, the whole list at once, as GitHub's settings do. In a project shared from GitHub (ADR 0325) they
 * are its iterations: the board's passes bring them (`team-board-sync.ts`) and nobody changes them here.
 */
const { issueSprints, issueProjects, projectIntegrations: configs, githubAppInstallations: installs } = schema;

export const SPRINT_NAME_MAX = 80;
export const SPRINT_DAYS_MAX = 366;
/** Weekly ones for years. */
export const SPRINTS_MAX = 500;

/** A task's sprint as its card shows it. `startDate`: its first day, `days`: how many it lasts. */
export interface IssueSprintRef {
  id: string;
  name: string;
  startDate: string;
  days: number;
}

/** A project's sprints, for who may plan with them. */
export interface ProjectSprints {
  projectId: string;
  /** They are a GitHub project's: only changed there, at `url`. Null: the project's own. */
  github: { url: string | null } | null;
  /** The board columns whose new tasks start in no sprint (GitHub's backlog). */
  unplannedColumns: string[];
  sprints: IssueSprintRef[];
  /** The fields its GitHub project brings (ADR 0327). */
  fields: ProjectField[];
  /** The color each board column has there. */
  columnColors: { columnId: string; color: string }[];
}

export interface SprintInput {
  /** One it already has, whose tasks stay in it. */
  id?: string;
  name: string;
  startDate: string;
  days: number;
}

type SprintRow = typeof issueSprints.$inferSelect;
const DAY_MS = 86_400_000;

export const sprintRef = (s: SprintRow): IssueSprintRef => ({
  id: s.id,
  name: s.name,
  startDate: s.startDate,
  days: s.days,
});

/** The sprints of these tasks, by sprint id. */
export async function sprintsById(db: Database, ids: (string | null)[]) {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  const rows = wanted.length ? await db.select().from(issueSprints).where(inArray(issueSprints.id, wanted)) : [];
  return new Map(rows.map((s) => [s.id, sprintRef(s)]));
}

const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY_MS;
export const today = (now = new Date()) => now.toISOString().slice(0, 10);

/**
 * The sprint `day` falls in, the last one that ended before it and the first one that starts after it: what GitHub
 * calls `@current`, `@previous` and `@next`. During a break between two sprints there is no current one.
 */
export function sprintsAround<S extends Pick<IssueSprintRef, "startDate" | "days">>(
  sprints: readonly S[],
  day: string,
) {
  const at = dayNumber(day);
  const sorted = [...sprints].sort((a, b) => a.startDate.localeCompare(b.startDate));
  const start = (s: S) => dayNumber(s.startDate);
  return {
    previous: sorted.filter((s) => start(s) + s.days <= at).at(-1) ?? null,
    current: sorted.find((s) => start(s) <= at && at < start(s) + s.days) ?? null,
    next: sorted.find((s) => start(s) > at) ?? null,
  };
}

/** The sprints of every project that has them. A project shared from GitHub shows its own to who sees its tasks. */
export async function listIssueSprints(db: Database, userId: string, orgId: string): Promise<ProjectSprints[]> {
  const membership = await requireActiveMembership(db, userId, orgId);
  const [rows, fields, boards] = await Promise.all([
    db.select().from(issueSprints).where(eq(issueSprints.orgId, orgId)).orderBy(asc(issueSprints.startDate)),
    db
      .select()
      .from(schema.issueFields)
      .where(eq(schema.issueFields.orgId, orgId))
      .orderBy(asc(schema.issueFields.position)),
    db
      .select({ projectId: configs.projectId, settings: configs.settings, owner: installs.accountLogin })
      .from(configs)
      .leftJoin(
        installs,
        and(eq(installs.orgId, configs.orgId), sql`${installs.installationId}::text = ${configs.connectionId}`),
      )
      .where(and(eq(configs.orgId, orgId), eq(configs.provider, TEAM_BOARD))),
  ]);
  const out = new Map<string, ProjectSprints>();
  const hidden = new Set<string>();
  for (const b of boards) {
    const own = fields.filter((f) => f.projectId === b.projectId);
    const settings = b.settings as TeamBoardSettings;
    if (!can(membership, "administrator") && !(await teamAudience(db, orgId, settings.audience)).includes(userId)) {
      hidden.add(b.projectId);
      continue;
    }
    out.set(b.projectId, {
      projectId: b.projectId,
      github: { url: b.owner ? `https://github.com/orgs/${b.owner}/projects/${settings.number}/settings` : null },
      unplannedColumns: settings.sprint?.skip ?? [],
      sprints: [],
      fields: fieldRefs(own),
      columnColors: statusColors(own),
    });
  }
  for (const s of rows) {
    if (hidden.has(s.projectId)) continue;
    const project = out.get(s.projectId) ?? {
      projectId: s.projectId,
      github: null,
      unplannedColumns: [],
      sprints: [],
      fields: [],
      columnColors: [],
    };
    project.sprints.push(sprintRef(s));
    out.set(s.projectId, project);
  }
  return [...out.values()];
}

function cleanSprints(list: SprintInput[]) {
  if (list.length > SPRINTS_MAX)
    throw new ValidationError(`A project holds at most ${SPRINTS_MAX} sprints`, "issue_sprint.too_many", {
      max: SPRINTS_MAX,
    });
  const clean = list
    .map((s) => ({ ...s, name: s.name.trim().replace(/\s+/g, " ").slice(0, SPRINT_NAME_MAX).trim() }))
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
  for (const [at, s] of clean.entries()) {
    if (!s.name) throw new ValidationError("name is required");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s.startDate) || Number.isNaN(dayNumber(s.startDate)))
      throw new ValidationError("startDate must be YYYY-MM-DD");
    if (!Number.isInteger(s.days) || s.days < 1 || s.days > SPRINT_DAYS_MAX)
      throw new ValidationError(`A sprint lasts 1 to ${SPRINT_DAYS_MAX} days`);
    const before = clean[at - 1];
    if (before && dayNumber(before.startDate) + before.days > dayNumber(s.startDate))
      throw new ValidationError(`"${s.name}" starts before "${before.name}" ends`, "issue_sprint.overlap", {
        name: s.name,
        before: before.name,
      });
  }
  return clean;
}

/** A project's own sprints as a person leaves them: the whole list. One left out goes, its tasks stay with none. */
export async function saveIssueSprints(
  deps: ProjectDeps,
  userId: string,
  orgId: string,
  projectId: string,
  list: SprintInput[],
): Promise<IssueSprintRef[]> {
  const { db } = deps;
  const membership = await requireActiveMembership(db, userId, orgId);
  if (!can(membership, "post")) throw new ForbiddenError();
  const sprints = cleanSprints(list);
  const mine = and(eq(issueSprints.orgId, orgId), eq(issueSprints.projectId, projectId));
  const saved = await db.transaction(async (tx) => {
    // Two people saving at once: the second one's whole list is what stays.
    const [project] = await tx
      .select({ id: issueProjects.id })
      .from(issueProjects)
      .where(and(eq(issueProjects.id, projectId), eq(issueProjects.orgId, orgId)))
      .for("update");
    if (!project) throw new NotFoundError("Project not found");
    const [board] = await tx
      .select({ id: configs.projectId })
      .from(configs)
      .where(and(eq(configs.orgId, orgId), eq(configs.provider, TEAM_BOARD), eq(configs.projectId, projectId)));
    if (board) throw new ValidationError("These sprints are GitHub's: change them there", "issue_sprint.github");
    const known = new Set((await tx.select({ id: issueSprints.id }).from(issueSprints).where(mine)).map((s) => s.id));
    const kept = sprints.flatMap((s) => (s.id && known.has(s.id) ? [s.id] : []));
    await tx.delete(issueSprints).where(and(mine, kept.length ? notInArray(issueSprints.id, kept) : undefined));
    for (const { id, name, startDate, days } of sprints) {
      if (id && known.delete(id))
        await tx.update(issueSprints).set({ name, startDate, days }).where(eq(issueSprints.id, id));
      else await tx.insert(issueSprints).values({ orgId, projectId, name, startDate, days });
    }
    return tx.select().from(issueSprints).where(mine).orderBy(asc(issueSprints.startDate));
  });
  await publishOrgEvent(deps.pubsub, { type: "org.broadcast", orgId, event: { type: "issue.projects" } });
  return saved.map(sprintRef);
}

/** A sprint a task of `projectId` may be in: one of that project's. */
export async function sprintForTask(db: Database, orgId: string, projectId: string | null, sprintId: string) {
  const [sprint] = projectId
    ? await db
        .select()
        .from(issueSprints)
        .where(and(eq(issueSprints.orgId, orgId), eq(issueSprints.projectId, projectId), eq(issueSprints.id, sprintId)))
    : [];
  if (!sprint) throw new ValidationError("That sprint isn't one of this task's project", "issue_sprint.not_found");
  return sprint;
}

/**
 * The sprint an agent named in a project: "current", "next", "previous" or a name, in any capitals. An unknown one is
 * refused with the ones around today, so a typo is corrected and never dropped; a project shared from GitHub names none,
 * whoever asked the agent may not see its tasks.
 */
export async function sprintByName(db: Database, orgId: string, projectId: string | null, name: string) {
  const rows = projectId
    ? await db
        .select()
        .from(issueSprints)
        .where(and(eq(issueSprints.orgId, orgId), eq(issueSprints.projectId, projectId)))
        .orderBy(asc(issueSprints.startDate))
    : [];
  if (!rows.length)
    throw new ValidationError(
      projectId
        ? "This project has no sprints"
        : "A sprint is a project's: the task needs a project with sprints first",
      "issue_sprint.not_found",
    );
  const word = name.trim().toLowerCase();
  const around = sprintsAround(rows, today());
  const found =
    word === "current" || word === "next" || word === "previous"
      ? around[word]
      : rows.filter((s) => s.name.toLowerCase() === word).at(-1);
  if (found) return found;
  const shared = await teamBoardOf(db, orgId, projectId);
  const near = (shared ? [] : [around.previous, around.current, around.next]).flatMap((s) =>
    s ? [`"${s.name}"`] : [],
  );
  throw new ValidationError(
    `There is no sprint "${name.trim()}" in this project.${near.length ? ` Around today: ${near.join(", ")}.` : ""}`,
    "issue_sprint.not_found",
  );
}

/** One of GitHub's iterations. */
export interface RemoteSprint {
  id: string;
  title: string;
  startDate: string;
  duration: number;
}

/**
 * Makes a shared project's sprints GitHub's iterations as they are now, by their id there. One of the project's own
 * from before it was shared becomes the iteration of the same name. Answers the sprints by GitHub's id, and the ids of
 * the ones GitHub no longer has.
 */
export async function takeRemoteSprints(tx: Executor, orgId: string, projectId: string, remote: RemoteSprint[]) {
  const where = and(eq(issueSprints.orgId, orgId), eq(issueSprints.projectId, projectId));
  const rows = await tx.select().from(issueSprints).where(where);
  const known = new Map(rows.flatMap((s) => (s.externalId ? [[s.externalId, s]] : [])));
  const own = rows.filter((s) => !s.externalId);
  const byRemote = new Map<string, SprintRow>();
  let changed = false;
  for (const r of remote) {
    const values = {
      name: r.title.trim().slice(0, SPRINT_NAME_MAX) || r.startDate,
      startDate: r.startDate,
      days: r.duration,
      externalId: r.id,
    };
    const at = own.findIndex((s) => s.name.toLowerCase() === values.name.toLowerCase());
    const current = known.get(r.id) ?? (at >= 0 ? own.splice(at, 1)[0] : undefined);
    if (current && (Object.keys(values) as (keyof typeof values)[]).every((k) => current[k] === values[k])) {
      byRemote.set(r.id, current);
      continue;
    }
    const [row] = current
      ? await tx.update(issueSprints).set(values).where(eq(issueSprints.id, current.id)).returning()
      : await tx
          .insert(issueSprints)
          .values({ orgId, projectId, ...values })
          .returning();
    if (row) byRemote.set(r.id, row);
    changed = true;
  }
  const gone = [...own, ...[...known.values()].filter((s) => !byRemote.has(s.externalId as string))];
  if (gone.length)
    await tx.delete(issueSprints).where(
      inArray(
        issueSprints.id,
        gone.map((s) => s.id),
      ),
    );
  return { byRemote, gone: gone.flatMap((s) => s.externalId ?? []), changed: changed || gone.length > 0 };
}
