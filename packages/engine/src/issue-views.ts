import { isDeepStrictEqual } from "node:util";
import { and, asc, type Database, type Executor, eq, isNull, ne, or, schema, sql } from "@agenteschat/db";
import { NotFoundError, ValidationError } from "./errors";
import { publishOrgEvent, publishUserEvent } from "./events";
import type { ProjectDeps } from "./issue-projects";
import { type IssuesView, issuesViewOf } from "./issues-view";
import { type Membership, requireActiveMembership, requirePermission } from "./organizations";
import { hiddenBoards } from "./team-board";

/**
 * Tasks' named views (ADR 0333): the tabs over the board. A view belongs to a place, every task or one project's
 * board, and is the workspace's or one person's own. What a person changes on it stays theirs until they save it. The
 * configuration itself is `issuesViewOf`'s: this file only tells apart the parts that are always each person's.
 */
const { issueViews, issueViewStates: states, issueProjects } = schema;

export const ISSUE_VIEW_NAME_MAX = 60;
/** The shared views a place holds, and the ones each person keeps there for themselves. */
export const ISSUE_VIEWS_MAX = 50;
/** Never a change to a view: how wide a person's columns are, and what they folded. */
const PERSONAL = ["collapsed", "widths"] as const satisfies (keyof IssuesView)[];

/** Parts that say one thing in two ways: a change to either keeps both, or the saved one would undo it (`issuesViewOf`). */
const ORDER: readonly string[] = ["sort", "sorts"] satisfies (keyof IssuesView)[];

/** A named view as one person has it. */
export interface NamedIssuesView {
  id: string;
  /** The project whose board it is on; null: over every task. */
  projectId: string | null;
  name: string;
  /** Only this person's: nobody else learns of it. */
  private: boolean;
  /** As saved. */
  view: IssuesView;
  /** As this person has it now: over the saved one, what they changed, their folded groups and their widths. */
  mine: IssuesView;
  /** The one they opened last there. */
  open: boolean;
}

type ViewRow = typeof issueViews.$inferSelect;
type Parts = Record<string, unknown>;

const isPersonal = (part: string) => (PERSONAL as readonly string[]).includes(part);
const partsOf = (view: IssuesView, keep: (part: string, value: unknown) => boolean): Parts =>
  Object.fromEntries(Object.entries(view).filter(([part, value]) => keep(part, value)));
const personalOf = (view: IssuesView) => partsOf(view, isPersonal);
const sharedOf = (view: IssuesView) => partsOf(view, (part) => !isPersonal(part));

function named(row: ViewRow, state: Pick<typeof states.$inferSelect, "draft" | "personal" | "open"> | null) {
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    private: row.ownerUserId !== null,
    view: issuesViewOf(row.view),
    mine: issuesViewOf({ ...row.view, ...state?.draft, ...state?.personal }),
    open: state?.open ?? false,
  } satisfies NamedIssuesView;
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

/** One change to a workspace's views at a time: their limit and their order are counted over all of a place. */
const lock = (tx: Executor, orgId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`issue-views:${orgId}`}))`);

/** Every named view this person has, of every task and of each project they see, in the tabs' order. */
export async function listNamedIssuesViews(db: Database, userId: string, orgId: string): Promise<NamedIssuesView[]> {
  const membership = await requirePermission(db, userId, orgId, "read");
  const [rows, hidden] = await Promise.all([
    db
      .select({ view: issueViews, state: states })
      .from(issueViews)
      .leftJoin(states, and(eq(states.viewId, issueViews.id), eq(states.userId, userId)))
      .where(seen(orgId, userId))
      .orderBy(asc(issueViews.position), asc(issueViews.id)),
    hiddenBoards(db, membership, orgId, userId),
  ]);
  return rows.filter((r) => !r.view.projectId || !hidden.has(r.view.projectId)).map((r) => named(r.view, r.state));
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
  const [row] = await db
    .select()
    .from(issueViews)
    .where(and(eq(issueViews.id, viewId), seen(orgId, userId)));
  if (!row || (row.projectId && (await hiddenBoards(db, membership, orgId, userId)).has(row.projectId)))
    throw new NotFoundError("View not found");
  if (change && row.ownerUserId === null) await requirePermission(db, userId, orgId, "post");
  return row;
}

async function requireRoom(tx: Executor, orgId: string, projectId: string | null, owner: string | null) {
  const [held] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(issueViews)
    .where(
      and(
        eq(issueViews.orgId, orgId),
        at(projectId),
        owner ? eq(issueViews.ownerUserId, owner) : isNull(issueViews.ownerUserId),
      ),
    );
  if ((held?.count ?? 0) >= ISSUE_VIEWS_MAX)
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
  const [state] = await db.select().from(states).where(stateOf(row.id, userId));
  return named(row, state ?? null);
}

/** Saves a configuration as a new view, last among the tabs. */
export async function createNamedIssuesView(
  deps: ProjectDeps,
  userId: string,
  orgId: string,
  input: { name: string; projectId: string | null; private: boolean; view: unknown },
): Promise<NamedIssuesView> {
  const { db } = deps;
  const membership = await requirePermission(db, userId, orgId, input.private ? "read" : "post");
  const { projectId } = input;
  if (projectId) await requirePlace(db, membership, orgId, userId, projectId);
  const name = cleanName(input.name);
  const view = issuesViewOf(input.view);
  const owner = input.private ? userId : null;
  const row = await db.transaction(async (tx) => {
    await lock(tx, orgId);
    await requireRoom(tx, orgId, projectId, owner);
    const [last] = await tx
      .select({ position: sql<number>`coalesce(max(${issueViews.position}), 0)::float8` })
      .from(issueViews)
      .where(and(eq(issueViews.orgId, orgId), at(projectId)));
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

/** Its place one tab to a side, among the tabs this person sees: what they don't see is never told of. */
async function besideNeighbour(tx: Executor, row: ViewRow, userId: string, side: "left" | "right") {
  const place = and(eq(issueViews.orgId, row.orgId), at(row.projectId));
  const tabs = () =>
    tx
      .select({ id: issueViews.id, position: issueViews.position })
      .from(issueViews)
      .where(and(place, seen(row.orgId, userId)))
      .orderBy(asc(issueViews.position), asc(issueViews.id));
  const between = async () => {
    const list = await tabs();
    const now = list.findIndex((v) => v.id === row.id);
    const next = side === "left" ? list[now - 1] : list[now + 1];
    if (!next) return row.position;
    const past = side === "left" ? list[now - 2] : list[now + 2];
    if (!past) return next.position + (side === "left" ? -1 : 1);
    const middle = (next.position + past.position) / 2;
    return middle === next.position || middle === past.position ? null : middle;
  };
  const found = await between();
  if (found !== null) return found;
  // No number is left between the two (after dozens of moves in one spot): whole numbers again, in the same order.
  await tx.execute(sql`
    update ${issueViews} set position = n.at
    from (select id, row_number() over (order by position, id) as at from ${issueViews} where ${place}) n
    where ${issueViews}.id = n.id`);
  return (await between()) ?? row.position;
}

/**
 * Renames a view, saves a configuration in it, moves it one tab to a side, or changes whose it is. One made private
 * leaves everyone else's tabs, with what they had changed on it.
 */
export async function updateNamedIssuesView(
  deps: ProjectDeps,
  userId: string,
  orgId: string,
  viewId: string,
  patch: { name?: string; view?: unknown; private?: boolean; move?: "left" | "right" },
): Promise<NamedIssuesView> {
  const { db } = deps;
  const current = await requireView(db, userId, orgId, viewId, true);
  const owner = patch.private === undefined ? current.ownerUserId : patch.private ? userId : null;
  const handed = owner !== current.ownerUserId;
  if (handed) await requirePermission(db, userId, orgId, "post");
  const view = patch.view === undefined ? null : issuesViewOf(patch.view);
  const row = await db.transaction(async (tx) => {
    await lock(tx, orgId);
    if (handed) await requireRoom(tx, orgId, current.projectId, owner);
    const [saved] = await tx
      .update(issueViews)
      .set({
        updatedAt: new Date(),
        ownerUserId: owner,
        ...(patch.name === undefined ? {} : { name: cleanName(patch.name) }),
        ...(view ? { view: sharedOf(view) } : {}),
      })
      // Taken by someone else since it was read: no longer theirs to change.
      .where(and(eq(issueViews.id, viewId), seen(orgId, userId)))
      .returning();
    if (!saved) throw new NotFoundError("View not found");
    if (view) await putState(tx, saved, userId, { draft: {}, personal: personalOf(view) });
    if (handed && owner) await tx.delete(states).where(and(eq(states.viewId, viewId), ne(states.userId, owner)));
    if (!patch.move) return saved;
    const position = await besideNeighbour(tx, saved, userId, patch.move);
    await tx.update(issueViews).set({ position }).where(eq(issueViews.id, viewId));
    return { ...saved, position };
  });
  await announce(deps, orgId, handed ? null : owner);
  return mineNow(db, row, userId);
}

export async function deleteNamedIssuesView(deps: ProjectDeps, userId: string, orgId: string, viewId: string) {
  const row = await requireView(deps.db, userId, orgId, viewId, true);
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
  const row = await requireView(db, userId, orgId, viewId, false);
  const saved: Parts = { ...issuesViewOf(row.view) };
  const mine = issuesViewOf(view);
  const changed = Object.keys(mine).filter((part) => !isDeepStrictEqual(mine[part as keyof IssuesView], saved[part]));
  const reordered = changed.some((part) => ORDER.includes(part));
  const draft = partsOf(
    mine,
    (part) => !isPersonal(part) && (changed.includes(part) || (reordered && ORDER.includes(part))),
  );
  await putState(db, row, userId, { draft, personal: personalOf(mine) });
  return mineNow(db, row, userId);
}

/** Remembers which view this person opened last in a place. `viewId` null: their own unnamed one. */
export async function openNamedIssuesView(
  db: Database,
  userId: string,
  orgId: string,
  place: { projectId: string | null; viewId: string | null },
) {
  await requireActiveMembership(db, userId, orgId);
  const row = place.viewId ? await requireView(db, userId, orgId, place.viewId, false) : null;
  if (row && row.projectId !== place.projectId) throw new NotFoundError("View not found");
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
            where ${and(eq(issueViews.orgId, orgId), at(place.projectId))})`,
        ),
      );
    if (row) await putState(tx, row, userId, { open: true });
  });
}
