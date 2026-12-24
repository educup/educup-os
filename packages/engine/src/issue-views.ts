import { isDeepStrictEqual } from "node:util";
import { and, asc, type Database, type Executor, eq, isNull, ne, or, schema, sql } from "@agenteschat/db";
import { NotFoundError, ValidationError } from "./errors";
import { publishOrgEvent, publishUserEvent } from "./events";
import type { ProjectDeps } from "./issue-projects";
import { type IssuesView, issuesViewOf, ISSUES_VIEW_NO_PROJECT as NO_PROJECT } from "./issues-view";
import { type Membership, requireActiveMembership, requirePermission } from "./organizations";
import { hiddenBoards, TEAM_BOARD } from "./team-board";

/**
 * Tasks' named views (ADR 0333): the tabs over the board, one list of them whatever project is on screen, since the
 * project is a part of each view. A view is the workspace's or one person's own, and everyone has one more that is
 * always theirs ("My view", `MY_ISSUES_VIEW`). What a person changes on any of them stays theirs until they save it.
 * The configuration itself is `issuesViewOf`'s: this file only tells apart the parts that are always each person's.
 */
const { issueViews, issueViewStates: states, issueProjects, organizationMembers: members } = schema;

export const ISSUE_VIEW_NAME_MAX = 60;
/** The shared views a person can see, and the ones each keeps for themselves. */
export const ISSUE_VIEWS_MAX = 100;
/** The view everyone has, by its id: theirs alone, never deleted nor shared. */
export const MY_ISSUES_VIEW = "mine";
/** Never a change to a view: how wide a person's columns are, and what they folded. */
const PERSONAL = ["collapsed", "widths"] as const satisfies (keyof IssuesView)[];

/** Parts that say one thing in two ways: a change to either keeps both, or the saved one would undo it (`issuesViewOf`). */
const ORDER: readonly string[] = ["sort", "sorts"] satisfies (keyof IssuesView)[];

/** A view as one person has it. */
export interface NamedIssuesView {
  id: string;
  /** The project it is saved over, which is where an app of before `view.project` shows it; null: every task. */
  projectId: string | null;
  /** Empty: "My view" that its person never named. */
  name: string;
  /** Only this person's: nobody else learns of it. */
  private: boolean;
  /** As saved. */
  view: IssuesView;
  /** As this person has it now: over the saved one, what they changed, their folded groups and their widths. */
  mine: IssuesView;
  /** The one they opened last of its project. */
  open: boolean;
}
export interface NamedIssuesViews {
  /** The named ones, in the tabs' order. */
  views: NamedIssuesView[];
  /** "My view", and how many of the others stand before it. */
  own: NamedIssuesView & { index: number };
  /** The one opened last of all. */
  opened: string;
}

type ViewRow = typeof issueViews.$inferSelect;
type StateRow = Pick<typeof states.$inferSelect, "draft" | "personal" | "open">;
type Parts = Record<string, unknown>;
type Side = "left" | "right";

const json = (raw: unknown): Parts => (raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Parts) : {});
const isPersonal = (part: string) => (PERSONAL as readonly string[]).includes(part);
const partsOf = (view: IssuesView, keep: (part: string, value: unknown) => boolean): Parts =>
  Object.fromEntries(Object.entries(view).filter(([part, value]) => keep(part, value)));
const personalOf = (view: IssuesView) => partsOf(view, isPersonal);
const sharedOf = (view: IssuesView) => partsOf(view, (part) => !isPersonal(part));
const projectIdOf = (project: string) => (project && project !== NO_PROJECT ? project : null);

/** What `view` changes of `from`, personal parts aside; the order whole or not at all. */
function changesOf(view: IssuesView, from: IssuesView): Parts {
  const changed = Object.keys(view).filter(
    (part) => !isDeepStrictEqual(view[part as keyof IssuesView], from[part as keyof IssuesView]),
  );
  const reordered = changed.some((part) => ORDER.includes(part));
  return partsOf(view, (part) => !isPersonal(part) && (changed.includes(part) || (reordered && ORDER.includes(part))));
}

/** A configuration an app sent. One of before a part was in it says nothing of it, and leaves it as it is. */
const sent = (raw: unknown, now: Pick<IssuesView, "project" | "github" | "assignedToMe">) => {
  const { project = now.project, github = now.github, assignedToMe = now.assignedToMe, ...rest } = json(raw);
  return issuesViewOf({ ...rest, project, github, assignedToMe });
};

/** What a row's own configuration says, over the project its column names, which goes with that project. */
const savedOf = (row: ViewRow) =>
  issuesViewOf({ ...row.view, project: row.projectId ?? (row.view.project === NO_PROJECT ? NO_PROJECT : "") });

/** The workspace's projects: a change kept on one that is gone since is no change. */
type Projects = ReadonlySet<string>;
async function projectsOf(db: Executor, orgId: string): Promise<Projects> {
  const rows = await db.select({ id: issueProjects.id }).from(issueProjects).where(eq(issueProjects.orgId, orgId));
  return new Set(rows.map((p) => p.id));
}
const isGone = (projects: Projects, project: unknown) =>
  typeof project === "string" && projectIdOf(project) !== null && !projects.has(project);

function named(row: ViewRow, state: StateRow | null, projects: Projects) {
  const view = savedOf(row);
  const { project = view.project, ...draft } = state?.draft ?? {};
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    private: row.ownerUserId !== null,
    view,
    mine: issuesViewOf({
      ...view,
      ...draft,
      ...state?.personal,
      project: isGone(projects, project) ? view.project : project,
    }),
    open: state?.open ?? false,
  } satisfies NamedIssuesView;
}

/**
 * "My view", in the member's own row (`organization_members.issues_view`): the parts as they have them now, where apps
 * of before it could be saved read and write them, and under `own` the rest.
 */
interface OwnRow {
  mine: IssuesView;
  /** As saved, without the personal parts. Only while it differs from `mine`. */
  saved: Parts | null;
  name: string;
  /** Among the views' positions; null: before all of them. */
  position: number | null;
  /** The view opened last. Null: none since this is kept. */
  opened: string | null;
}

function ownOf(raw: unknown): OwnRow {
  const { own: kept, ...parts } = json(raw);
  const own = json(kept);
  return {
    mine: issuesViewOf(parts),
    saved: own.saved ? json(own.saved) : null,
    name: typeof own.name === "string" ? own.name : "",
    position: typeof own.position === "number" ? own.position : null,
    opened: typeof own.opened === "string" ? own.opened : null,
  };
}

const savedOwn = (own: OwnRow) => issuesViewOf(own.saved ?? sharedOf(own.mine));

function namedOwn(own: OwnRow, projects: Projects): NamedIssuesView {
  const live = (view: IssuesView) => (isGone(projects, view.project) ? { ...view, project: "" } : view);
  const view = live(savedOwn(own));
  return {
    id: MY_ISSUES_VIEW,
    projectId: projectIdOf(view.project),
    name: own.name,
    private: true,
    view,
    mine: live(own.mine),
    open: false,
  };
}

const memberRow = (orgId: string, userId: string) => and(eq(members.orgId, orgId), eq(members.userId, userId));

async function readOwn(db: Executor, orgId: string, userId: string) {
  const [row] = await db.select({ view: members.issuesView }).from(members).where(memberRow(orgId, userId));
  return ownOf(row?.view);
}

/** Changes the member's own row, one change at a time. */
async function writeOwn(tx: Executor, orgId: string, userId: string, change: (own: OwnRow) => Partial<OwnRow>) {
  const [row] = await tx
    .select({ view: members.issuesView })
    .from(members)
    .where(memberRow(orgId, userId))
    .for("update");
  const was = ownOf(row?.view);
  const own = { ...was, ...change(was) };
  const { mine, saved, name, position, opened } = own;
  const differs = saved !== null && Object.keys(changesOf(mine, issuesViewOf(saved))).length > 0;
  const kept = {
    ...(differs ? { saved } : {}),
    ...(name ? { name } : {}),
    ...(position === null ? {} : { position }),
    ...(opened === null ? {} : { opened }),
  };
  await tx
    .update(members)
    .set({ issuesView: { ...mine, ...(Object.keys(kept).length > 0 ? { own: kept } : {}) } })
    .where(memberRow(orgId, userId));
  return own;
}

function cleanName(name: string) {
  const n = name.trim().replace(/\s+/g, " ").slice(0, ISSUE_VIEW_NAME_MAX).trim();
  if (!n) throw new ValidationError("name is required");
  return n;
}

const at = (projectId: string | null) =>
  projectId ? eq(issueViews.projectId, projectId) : isNull(issueViews.projectId);
/** The workspace's and this person's own: another's is not there for anyone, administrators included. */
const seen = (orgId: string, userId: string) =>
  and(eq(issueViews.orgId, orgId), or(isNull(issueViews.ownerUserId), eq(issueViews.ownerUserId, userId)));
const stateOf = (viewId: string, userId: string) => and(eq(states.viewId, viewId), eq(states.userId, userId));

/** One change to a workspace's views at a time: their limit and their order are counted over all of them. */
const lock = (tx: Executor, orgId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`issue-views:${orgId}`}))`);

/** The rows of the views this person has, in the tabs' order, with their state of each. */
async function seenRows(db: Executor, orgId: string, userId: string, hidden: ReadonlySet<string>) {
  const rows = await db
    .select({ view: issueViews, state: states })
    .from(issueViews)
    .leftJoin(states, and(eq(states.viewId, issueViews.id), eq(states.userId, userId)))
    .where(seen(orgId, userId))
    .orderBy(asc(issueViews.position), asc(issueViews.id));
  return rows.filter((r) => !r.view.projectId || !hidden.has(r.view.projectId));
}

/** Every view this person has, those of a project they don't see left out. */
export async function listNamedIssuesViews(db: Database, userId: string, orgId: string): Promise<NamedIssuesViews> {
  const membership = await requirePermission(db, userId, orgId, "read");
  const [hidden, projects, own] = await Promise.all([
    hiddenBoards(db, membership, orgId, userId),
    projectsOf(db, orgId),
    readOwn(db, orgId, userId),
  ]);
  const rows = await seenRows(db, orgId, userId, hidden);
  const views = rows.map((r) => named(r.view, r.state, projects));
  const { position, opened } = own;
  // Before this was kept, the one opened last over every task is what opened.
  const last = opened === null ? views.find((v) => v.open && !v.projectId) : views.find((v) => v.id === opened);
  return {
    views,
    own: {
      ...namedOwn(own, projects),
      index: position === null ? 0 : rows.filter((r) => r.view.position < position).length,
    },
    opened: last?.id ?? MY_ISSUES_VIEW,
  };
}

/** The project is one of the workspace's that this person sees. */
async function requirePlace(db: Database, membership: Membership, orgId: string, userId: string, projectId: string) {
  const [project] = await db
    .select({ id: issueProjects.id })
    .from(issueProjects)
    .where(and(eq(issueProjects.id, projectId), eq(issueProjects.orgId, orgId)));
  if (!project || (await hiddenBoards(db, membership, orgId, userId)).has(projectId))
    throw new NotFoundError("Project not found");
}

/** A view this person sees. `change`: they may change it too, theirs or, being the workspace's, by posting tasks. */
async function requireView(db: Database, userId: string, orgId: string, viewId: string, change: boolean) {
  const membership = await requirePermission(db, userId, orgId, "read");
  const hidden = await hiddenBoards(db, membership, orgId, userId);
  const [row] = await db
    .select()
    .from(issueViews)
    .where(and(eq(issueViews.id, viewId), seen(orgId, userId)));
  if (!row || (row.projectId && hidden.has(row.projectId))) throw new NotFoundError("View not found");
  if (change && row.ownerUserId === null) await requirePermission(db, userId, orgId, "post");
  return { row, membership, hidden };
}

/** Counted over what this person sees: a refusal never tells of a view they can't. */
async function requireRoom(
  tx: Executor,
  orgId: string,
  userId: string,
  hidden: ReadonlySet<string>,
  owner: string | null,
) {
  const held = (await seenRows(tx, orgId, userId, hidden)).filter((r) => r.view.ownerUserId === owner);
  if (held.length >= ISSUE_VIEWS_MAX)
    throw new ValidationError(`At most ${ISSUE_VIEWS_MAX} views fit here`, "issue_view.too_many", {
      max: ISSUE_VIEWS_MAX,
    });
}

/** Tells who has the view on their tabs to read them again. Never which one, nor anyone of a private one. */
async function announce(deps: ProjectDeps, orgId: string, owner: string | null) {
  if (owner) await publishUserEvent(deps.pubsub, orgId, owner, { type: "issue.views" });
  else await publishOrgEvent(deps.pubsub, { type: "org.broadcast", orgId, event: { type: "issue.views" } });
}

/** What this person has of the view from now on. */
async function putState(
  tx: Executor,
  row: ViewRow,
  userId: string,
  state: { draft?: Parts; personal?: Parts; open?: boolean },
) {
  await tx
    .insert(states)
    .values({ orgId: row.orgId, viewId: row.id, userId, ...state })
    .onConflictDoUpdate({ target: [states.viewId, states.userId], set: state });
}

async function mineNow(db: Database, row: ViewRow, userId: string) {
  const [[state], projects] = await Promise.all([
    db.select().from(states).where(stateOf(row.id, userId)),
    projectsOf(db, row.orgId),
  ]);
  return named(row, state ?? null, projects);
}

/**
 * Saves a configuration as a new view, last among the tabs. `projectId`, where it is given, is the project an app of
 * before `view.project` has on screen, and it decides.
 */
export async function createNamedIssuesView(
  deps: ProjectDeps,
  userId: string,
  orgId: string,
  input: { name: string; projectId?: string | null; private: boolean; view: unknown },
): Promise<NamedIssuesView> {
  const { db } = deps;
  const membership = await requirePermission(db, userId, orgId, input.private ? "read" : "post");
  const asked = issuesViewOf(input.view);
  const projectId = input.projectId === undefined ? projectIdOf(asked.project) : input.projectId;
  const view = { ...asked, project: projectId ?? (asked.project === NO_PROJECT ? NO_PROJECT : "") };
  if (projectId) await requirePlace(db, membership, orgId, userId, projectId);
  const hidden = await hiddenBoards(db, membership, orgId, userId);
  const name = cleanName(input.name);
  const owner = input.private ? userId : null;
  const row = await db.transaction(async (tx) => {
    await lock(tx, orgId);
    await requireRoom(tx, orgId, userId, hidden, owner);
    const [last] = await tx
      .select({ position: sql<number>`coalesce(max(${issueViews.position}), 0)::float8` })
      .from(issueViews)
      .where(eq(issueViews.orgId, orgId));
    const [made] = await tx
      .insert(issueViews)
      .values({
        orgId,
        projectId,
        name,
        view: sharedOf(view),
        position: Number(last?.position ?? 0) + 1,
        ownerUserId: owner,
        createdBy: userId,
      })
      .returning();
    if (!made) throw new Error("insert returned nothing");
    await putState(tx, made, userId, { personal: personalOf(view) });
    return made;
  });
  await announce(deps, orgId, owner);
  return mineNow(db, row, userId);
}

/**
 * Moves a tab one place to a side among the ones this person sees: what they don't see is never told of. Everyone's
 * own view stands where each of them put it, so a tab that passes this person's moves that one instead, for them alone.
 */
async function moveTab(
  tx: Executor,
  orgId: string,
  userId: string,
  hidden: ReadonlySet<string>,
  id: string,
  side: Side,
) {
  type Tab = { id: string; position: number | null };
  const step = side === "left" ? -1 : 1;
  /** The tab that moves and its number; undefined: it is at the end already. Null: no number is left there. */
  const placed = async (): Promise<Tab | null | undefined> => {
    const { position } = await readOwn(tx, orgId, userId);
    const tabs: Tab[] = (await seenRows(tx, orgId, userId, hidden)).map(({ view }) => view);
    const before = position === null ? 0 : tabs.filter((v) => v.position !== null && v.position < position).length;
    tabs.splice(before, 0, { id: MY_ISSUES_VIEW, position });
    const from = tabs.findIndex((v) => v.id === id);
    const beside = tabs[from + step];
    if (from < 0 || !beside) return undefined;
    const own = id === MY_ISSUES_VIEW || beside.id === MY_ISSUES_VIEW;
    const moved = own ? MY_ISSUES_VIEW : id;
    const to = moved === id ? from + step : from;
    const rest = tabs.filter((v) => v.id !== moved);
    if (own && to === 0) return { id: moved, position: null };
    const low = rest[to - 1]?.position ?? null;
    const high = rest[to]?.position ?? null;
    if (low === null || high === null)
      return { id: moved, position: low !== null ? low + 1 : high !== null ? high - 1 : 1 };
    const middle = (low + high) / 2;
    return middle > low && middle < high ? { id: moved, position: middle } : null;
  };
  let tab = await placed();
  if (tab === null) {
    // None is left between the two (dozens of moves in one spot, or views of before they were one list): whole numbers
    // again, in the same order, each person's own between the same two.
    await tx.execute(sql`
      update ${members} set issues_view = jsonb_set(issues_view, '{own,position}', to_jsonb(0.5 + (
        select count(*) from ${issueViews} v
        where v.org_id = ${orgId} and v.position < (${members}.issues_view #>> '{own,position}')::float8)))
      where ${members}.org_id = ${orgId} and jsonb_typeof(${members}.issues_view #> '{own,position}') = 'number'`);
    await tx.execute(sql`
      update ${issueViews} set position = n.at
      from (select id, row_number() over (order by position, id) as at from ${issueViews} where org_id = ${orgId}) n
      where ${issueViews}.id = n.id`);
    tab = await placed();
  }
  if (!tab) return;
  const { position } = tab;
  if (tab.id === MY_ISSUES_VIEW) await writeOwn(tx, orgId, userId, () => ({ position }));
  else if (position !== null) await tx.update(issueViews).set({ position }).where(eq(issueViews.id, tab.id));
}

type ViewPatch = { name?: string; view?: unknown; private?: boolean; move?: Side };

/** "My view" takes the same changes, but it is always its person's. */
async function updateOwn(deps: ProjectDeps, userId: string, orgId: string, patch: ViewPatch) {
  const { db } = deps;
  const membership = await requirePermission(db, userId, orgId, "read");
  if (patch.private === false) throw new ValidationError("Your own view is only yours");
  const hidden = await hiddenBoards(db, membership, orgId, userId);
  const { name } = patch;
  await db.transaction(async (tx) => {
    await lock(tx, orgId);
    await writeOwn(tx, orgId, userId, (own) => ({
      ...(name === undefined ? {} : { name: cleanName(name) }),
      ...(patch.view === undefined ? {} : { mine: sent(patch.view, savedOwn(own)), saved: null }),
    }));
    if (patch.move) await moveTab(tx, orgId, userId, hidden, MY_ISSUES_VIEW, patch.move);
  });
  await announce(deps, orgId, userId);
  return ownNow(db, orgId, userId);
}

const ownNow = async (db: Database, orgId: string, userId: string) =>
  namedOwn(await readOwn(db, orgId, userId), await projectsOf(db, orgId));

/**
 * Renames a view, saves a configuration in it, moves it one tab to a side, or changes whose it is. One made private
 * leaves everyone else's tabs, with what they had changed on it.
 */
export async function updateNamedIssuesView(
  deps: ProjectDeps,
  userId: string,
  orgId: string,
  viewId: string,
  patch: ViewPatch,
): Promise<NamedIssuesView> {
  if (viewId === MY_ISSUES_VIEW) return updateOwn(deps, userId, orgId, patch);
  const { db } = deps;
  const { row: current, membership, hidden } = await requireView(db, userId, orgId, viewId, true);
  const owner = patch.private === undefined ? current.ownerUserId : patch.private ? userId : null;
  const handed = owner !== current.ownerUserId;
  if (handed) await requirePermission(db, userId, orgId, "post");
  const view = patch.view === undefined ? null : sent(patch.view, savedOf(current));
  const projectId = view && projectIdOf(view.project);
  if (projectId && projectId !== current.projectId) await requirePlace(db, membership, orgId, userId, projectId);
  const row = await db.transaction(async (tx) => {
    await lock(tx, orgId);
    if (handed) await requireRoom(tx, orgId, userId, hidden, owner);
    const [saved] = await tx
      .update(issueViews)
      .set({
        updatedAt: new Date(),
        ownerUserId: owner,
        ...(patch.name === undefined ? {} : { name: cleanName(patch.name) }),
        ...(view ? { view: sharedOf(view), projectId } : {}),
      })
      // Taken by someone else since it was read: no longer theirs to change.
      .where(and(eq(issueViews.id, viewId), seen(orgId, userId)))
      .returning();
    if (!saved) throw new NotFoundError("View not found");
    if (view) await putState(tx, saved, userId, { draft: {}, personal: personalOf(view) });
    if (handed && owner) await tx.delete(states).where(and(eq(states.viewId, viewId), ne(states.userId, owner)));
    if (patch.move) await moveTab(tx, orgId, userId, hidden, viewId, patch.move);
    return saved;
  });
  await announce(deps, orgId, handed ? null : owner);
  return mineNow(db, row, userId);
}

export async function deleteNamedIssuesView(deps: ProjectDeps, userId: string, orgId: string, viewId: string) {
  const { row } = await requireView(deps.db, userId, orgId, viewId, true);
  await deps.db.delete(issueViews).where(and(eq(issueViews.id, viewId), seen(orgId, userId)));
  await announce(deps, orgId, row.ownerUserId);
}

/**
 * How this person looks at the view from now on, for them alone. Only what differs from the saved view is kept, so
 * what someone else saves in the other parts still reaches them, and going back to the saved ones leaves no change.
 */
export async function keepNamedIssuesView(
  db: Database,
  userId: string,
  orgId: string,
  viewId: string,
  view: unknown,
): Promise<NamedIssuesView> {
  if (viewId === MY_ISSUES_VIEW) {
    await requirePermission(db, userId, orgId, "read");
    await db.transaction((tx) =>
      writeOwn(tx, orgId, userId, (own) => ({ mine: sent(view, own.mine), saved: own.saved ?? sharedOf(own.mine) })),
    );
    return ownNow(db, orgId, userId);
  }
  const { row } = await requireView(db, userId, orgId, viewId, false);
  const now = await mineNow(db, row, userId);
  const mine = sent(view, now.mine);
  await putState(db, row, userId, { draft: changesOf(mine, now.view), personal: personalOf(mine) });
  return mineNow(db, row, userId);
}

/** Remembers which view this person opened last. `viewId` null: their own; `projectId` is then where they were. */
export async function openNamedIssuesView(
  db: Database,
  userId: string,
  orgId: string,
  place: { projectId: string | null; viewId: string | null },
) {
  await requireActiveMembership(db, userId, orgId);
  const row = place.viewId ? (await requireView(db, userId, orgId, place.viewId, false)).row : null;
  // An app of before the one list keeps one for each project, and a link to a project's board opens that one.
  const projectId = row ? row.projectId : place.projectId;
  await db.transaction(async (tx) => {
    await tx
      .update(states)
      .set({ open: false })
      .where(
        and(
          eq(states.orgId, orgId),
          eq(states.userId, userId),
          eq(states.open, true),
          sql`${states.viewId} in (select ${issueViews.id} from ${issueViews}
            where ${and(eq(issueViews.orgId, orgId), at(projectId))})`,
        ),
      );
    if (row) await putState(tx, row, userId, { open: true });
    await writeOwn(tx, orgId, userId, () => ({ opened: row?.id ?? MY_ISSUES_VIEW }));
  });
}

/** "My view" as an app of before it could be saved reads it: as the person has it now (the default until then). */
export async function myIssuesView(db: Database, orgId: string, userId: string): Promise<IssuesView> {
  await requirePermission(db, userId, orgId, "read");
  return (await ownNow(db, orgId, userId)).mine;
}

/**
 * "My view" as such an app writes it: whole, and with no way to save it after. So what it changed is saved at once, and
 * what the person has changed elsewhere and not saved yet stays as it was.
 */
export async function setMyIssuesView(db: Database, orgId: string, userId: string, view: unknown): Promise<IssuesView> {
  await requirePermission(db, userId, orgId, "read");
  await db.transaction((tx) =>
    writeOwn(tx, orgId, userId, (own) => {
      const mine = sent(view, own.mine);
      return { mine, saved: { ...sharedOf(savedOwn(own)), ...changesOf(mine, own.mine) } };
    }),
  );
  return (await ownNow(db, orgId, userId)).mine;
}

/**
 * A project is about to be deleted: the views over it stay, over every task, as its tasks stay with no project. The
 * shared ones of a project only some people see go with it, since staying would show them, and their names, to everyone.
 */
export async function releaseProjectViews(tx: Executor, orgId: string, projectId: string) {
  const [shared] = await tx
    .select({ id: schema.projectIntegrations.projectId })
    .from(schema.projectIntegrations)
    .where(
      and(eq(schema.projectIntegrations.projectId, projectId), eq(schema.projectIntegrations.provider, TEAM_BOARD)),
    );
  await tx
    .update(issueViews)
    .set({ projectId: null, view: sql`${issueViews.view} || '{"project":""}'::jsonb` })
    .where(
      and(
        eq(issueViews.orgId, orgId),
        eq(issueViews.projectId, projectId),
        shared ? sql`${issueViews.ownerUserId} is not null` : undefined,
      ),
    );
}

/** After it: everyone reads their views again. */
export const announceIssueViews = (deps: ProjectDeps, orgId: string) => announce(deps, orgId, null);
