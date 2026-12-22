import { and, asc, type Database, eq, inArray, isNull, schema, sql } from "@agenteschat/db";
import type { GitHubAppAccess } from "./git/github-call";
import { githubProjects } from "./git/github-projects";
import { type Identity, projectBinding } from "./git/github-projects-api";
import { type FieldConflict, reconcileTitles, type SyncSelection } from "./project-reconcile";
import { TEAM_BOARD } from "./team-board";

const { projectIntegrations: configs, issueProjects, projectSyncEvents: events } = schema;
type Config = typeof configs.$inferSelect;
type Scope = { orgId: string; installation: string };
type Project = Scope & { projectId: string };
const target = ({ orgId, installation, projectId }: Project) =>
  and(
    eq(configs.orgId, orgId),
    eq(configs.provider, "github"),
    eq(configs.connectionId, installation),
    eq(configs.projectId, projectId),
    eq(configs.state, "active"),
  );
function syncContext(db: Database, access: GitHubAppAccess, row: Config, actorId?: string, lease?: string) {
  const { orgId, connectionId: installation, projectId, version, remoteProject, mode } = row;
  const settings = row.settings as Pick<SyncSelection, "number" | "mappings" | "destinations" | "scope"> & {
    actorId: string;
  };
  if ((mode !== "two-way" && mode !== "inbound") || !settings.actorId || (actorId && actorId !== settings.actorId))
    throw Error("project.denied");
  const ctx = {
    orgId,
    actorId: settings.actorId,
    connectionId: installation,
    version,
    remoteProject,
    provider: "github",
  };
  const selection: SyncSelection = {
    projectId,
    scope: settings.scope,
    number: settings.number,
    mappings: settings.mappings,
    destinations: settings.destinations,
    mode,
    ...(row.cursor ? { cursor: row.cursor } : {}),
  };
  const where = and(
    target({ orgId, installation, projectId }),
    eq(configs.version, version),
    eq(configs.remoteProject, remoteProject),
    eq(configs.mode, mode),
    lease ? eq(configs.lease, lease) : undefined,
  );
  const provider = githubProjects(db, access, {
    scope: settings.scope,
    number: settings.number,
    destinations: new Set(settings.destinations),
    mappings: settings.mappings,
    allowTitleWrites: mode === "two-way",
    active: async () => {
      const [active] = await db
        .select({ id: configs.projectId })
        .from(configs)
        .innerJoin(
          issueProjects,
          and(
            eq(issueProjects.orgId, configs.orgId),
            eq(issueProjects.id, configs.projectId),
            isNull(issueProjects.archivedAt),
          ),
        )
        .where(where);
      return !!active;
    },
  });
  return { ctx, provider, selection };
}

export async function wakeProjectSync(db: Database, { orgId, installation }: Scope) {
  await db
    .update(configs)
    .set({ nextSync: new Date() })
    .where(
      and(
        inArray(configs.provider, ["github-private", TEAM_BOARD]),
        eq(configs.orgId, orgId),
        eq(configs.connectionId, installation),
        eq(configs.state, "active"),
        // A team board's pass in flight keeps an earlier date as its next one: what just changed is read again.
        sql`(${configs.lease} is null or ${configs.provider} = ${TEAM_BOARD})`,
        sql`(${configs.provider} <> ${TEAM_BOARD} or ${configs.failures} = 0)`,
      ),
    );
  await db
    .update(configs)
    .set({ nextSync: null })
    .where(
      and(
        eq(configs.provider, "github"),
        eq(configs.orgId, orgId),
        eq(configs.connectionId, installation),
        eq(configs.state, "active"),
        eq(configs.failures, 0),
      ),
    );
}

/** Each pass advances at most one bounded page per project. Lease expiry allows recovery after a crash. */
export async function runProjectSync(db: Database, access: GitHubAppAccess, scope?: Scope) {
  const result = { completed: 0, failed: 0 };
  if (!access.app()) return result;
  const due = and(
    eq(configs.provider, "github"),
    eq(configs.state, "active"),
    sql`${configs.mode} in ('inbound','two-way')`,
    sql`(${configs.nextSync} is null or ${configs.nextSync}<=now()) and (${configs.leaseUntil} is null or ${configs.leaseUntil}<=now())`,
    scope ? and(eq(configs.orgId, scope.orgId), eq(configs.connectionId, scope.installation)) : undefined,
  );
  const batch = await db
    .select()
    .from(configs)
    .where(due)
    .orderBy(sql`${configs.nextSync} asc nulls first`, asc(configs.projectId))
    .limit(8);
  for (const candidate of batch) {
    const lease = Bun.randomUUIDv7();
    const filter = target({ ...candidate, installation: candidate.connectionId });
    const [row] = await db
      .update(configs)
      // A null nextSync after this claim means another webhook arrived while the page was in flight.
      .set({ lease, leaseUntil: sql`now()+interval '20 minutes'`, nextSync: sql`now()` })
      .where(and(due, filter))
      .returning();
    if (!row) continue;
    const held = and(filter, eq(configs.lease, lease));
    try {
      const { provider, ctx, selection } = syncContext(db, access, row, undefined, lease);
      const page = await reconcileTitles(db, provider, ctx, selection);
      await db
        .update(configs)
        .set({
          lease: null,
          leaseUntil: null,
          nextSync: sql`case when ${configs.nextSync} is null then null else now() + ${page.next ? 1 : 5} * interval '1 minute' end`,
          failures: 0,
        })
        .where(held);
      result.completed++;
    } catch (error) {
      const delay =
        error instanceof Error && "retryAfterMs" in error && typeof error.retryAfterMs === "number"
          ? error.retryAfterMs
          : 0;
      const backoff = 60000 * 2 ** Math.min(row.failures, 6);
      await db
        .update(configs)
        .set({
          lease: null,
          leaseUntil: null,
          nextSync: new Date(Date.now() + Math.max(delay, backoff) + Math.floor(Math.random() * 10000)),
          failures: row.failures + 1,
        })
        .where(held);
      result.failed++;
    }
  }
  return result;
}

async function conflicts(
  db: Database,
  access: GitHubAppAccess,
  input: Project & Identity,
  decision?: { delivery: string; choices: Record<string, "local" | "remote"> },
) {
  await projectBinding(db, input);
  const [row] = await db.select().from(configs).where(target(input));
  if (row?.mode !== "two-way") throw Error("project.denied");
  const { ctx, provider, selection } = syncContext(db, access, row, input.actorId);
  const pending = await db
    .select()
    .from(events)
    .where(
      and(
        eq(events.orgId, input.orgId),
        eq(events.actorId, input.actorId),
        eq(events.provider, "github"),
        eq(events.connectionId, input.installation),
        eq(events.checkpoint, "conflict"),
        sql`${events.conflict}->>'projectId'=${input.projectId}`,
        decision ? eq(events.delivery, decision.delivery) : undefined,
      ),
    )
    .orderBy(asc(events.createdAt))
    .limit(100);
  const result: FieldConflict[] = [];
  // Read current values instead of persisting copies of task bodies or serving a stale diff after revocation.
  const pages = new Set(pending.map((e) => (e.conflict as { cursor: string | null }).cursor));
  for (const cursor of [...pages].slice(0, 4)) {
    const deliveries = new Set(
      pending.filter((e) => (e.conflict as { cursor: string | null }).cursor === cursor).map((e) => e.delivery),
    );
    await reconcileTitles(
      db,
      provider,
      ctx,
      { ...selection, cursor: cursor ?? undefined },
      { deliveries, result, choices: decision?.choices },
    );
  }
  return result;
}
export function listProjectConflicts(db: Database, access: GitHubAppAccess, input: Project & Identity) {
  return conflicts(db, access, input);
}
export async function resolveProjectConflict(
  db: Database,
  access: GitHubAppAccess,
  input: Project & Identity & { delivery: string; choices: Record<string, "local" | "remote"> },
) {
  if (!(await conflicts(db, access, input, input)).length) throw Error("project.stale");
  return { resolved: true };
}

async function configuration(db: Database, input: Project & Identity) {
  await projectBinding(db, input);
  const [row] = await db
    .select()
    .from(configs)
    .where(
      and(
        eq(configs.orgId, input.orgId),
        eq(configs.provider, "github"),
        eq(configs.connectionId, input.installation),
        eq(configs.projectId, input.projectId),
      ),
    );
  if (!row) return null;
  const settings = row.settings as Pick<SyncSelection, "number" | "mappings" | "destinations" | "scope"> & {
    actorId: string;
  };
  if (settings.actorId !== input.actorId) throw Error("project.denied");
  return { row, settings };
}
export async function projectSyncStatus(db: Database, input: Project & Identity) {
  const current = await configuration(db, input);
  if (!current) return null;
  const { row, settings } = current;
  const { mode, state: syncState, version, lastSuccess, failures, remoteProject } = row;
  const { taskExternalLinks: links, issues } = schema;
  const drafts = await db
    .select({ taskId: links.taskId })
    .from(links)
    .innerJoin(
      issues,
      and(
        eq(issues.id, links.taskId),
        eq(issues.orgId, links.orgId),
        eq(issues.projectId, input.projectId),
        eq(issues.restricted, false),
        isNull(issues.channelId),
      ),
    )
    .where(
      and(
        eq(links.orgId, input.orgId),
        eq(links.provider, "github"),
        eq(links.connectionId, input.installation),
        isNull(links.destination),
      ),
    );
  const activity = await db
    .select({
      checkpoint: events.checkpoint,
      origin: events.origin,
      createdAt: events.createdAt,
      // Status covers the whole project, even when the displayed activity is truncated.
      pending: sql<boolean>`bool_or(${events.checkpoint} in ('queued','pending','sending','creating','attach','comment-sending')) over ()`,
    })
    .from(events)
    .innerJoin(
      links,
      and(
        eq(events.orgId, links.orgId),
        eq(events.provider, links.provider),
        eq(events.connectionId, links.connectionId),
        eq(events.resourceId, links.resourceId),
      ),
    )
    .innerJoin(
      issues,
      and(
        eq(issues.id, links.taskId),
        eq(issues.orgId, links.orgId),
        eq(issues.projectId, input.projectId),
        eq(issues.restricted, false),
        isNull(issues.channelId),
      ),
    )
    .where(
      and(
        eq(events.orgId, input.orgId),
        eq(events.provider, "github"),
        eq(events.connectionId, input.installation),
        sql`${events.origin} in ('local','remote')`,
      ),
    )
    .orderBy(sql`${events.createdAt} desc`)
    .limit(25);
  return {
    mode,
    draftTaskIds: drafts.map((d) => d.taskId),
    state: syncState,
    version,
    ...(row.cursor ? { cursor: row.cursor } : {}),
    lastSuccess: lastSuccess?.toISOString() ?? null,
    failures,
    remoteProject,
    scope: settings.scope,
    number: settings.number,
    mappings: settings.mappings ?? {},
    destinations: settings.destinations,
    queued: syncState === "active" && !row.nextSync,
    pending: !!row.cursor || !!(row.leaseUntil && row.leaseUntil > new Date()) || !!activity[0]?.pending,
    activity: activity.map(({ checkpoint, origin, createdAt }) => ({
      checkpoint,
      origin,
      createdAt: createdAt.toISOString(),
    })),
  };
}

export async function setProjectSyncState(
  db: Database,
  input: Project & Identity & { action: "sync" | "pause" | "resume" | "disconnect" },
) {
  const current = await configuration(db, input);
  if (!current) throw Error("project.denied");
  const { row } = current;
  if (input.action === "sync") {
    // Queue one pass for this connection only. Keep the current lease, cursor and provider backoff.
    const [queued] = await db
      .update(configs)
      .set({ nextSync: null })
      .where(
        and(
          target(input),
          eq(configs.version, row.version),
          sql`${configs.mode} in ('inbound','two-way')`,
          sql`(${configs.failures}=0 or ${configs.nextSync} is null or ${configs.nextSync}<=now())`,
        ),
      )
      .returning({ state: configs.state });
    if (!queued) throw Error("project.denied");
    return queued;
  }
  const state = input.action === "pause" ? "paused" : input.action === "resume" ? "active" : "disconnected";
  if (state === row.state) return { state };
  if (row.state === "completed" || (row.state === "disconnected" && input.action !== "resume"))
    throw Error("project.denied");
  const [updated] = await db
    .update(configs)
    .set({
      state,
      // Toggling pause or reconnecting must not bypass GitHub's retry window.
      nextSync: sql`case when ${configs.failures}>0 then ${configs.nextSync} else null end`,
      lease: null,
      leaseUntil: null,
    })
    .where(
      and(
        eq(configs.orgId, input.orgId),
        eq(configs.provider, "github"),
        eq(configs.connectionId, input.installation),
        eq(configs.projectId, input.projectId),
        eq(configs.version, row.version),
        eq(configs.state, row.state),
      ),
    )
    .returning();
  if (!updated) throw Error("project.stale");
  return { state };
}
