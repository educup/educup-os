import type { KeyWrapper } from "@agenteschat/adapters";
import { and, asc, type Database, eq, isNull, lte, schema, sql } from "@agenteschat/db";
import type { ProjectScope } from "@agenteschat/live/github";
import { sha256 } from "../crypto";
import { can, getMembership, requireChangePermission } from "../organizations";
import { absorb } from "../personal-agents/provenance";
import { audienceOfAnchors } from "../personal-agents/reach";
import { personBehindCall, routineCreatorOfCall } from "../requester";
import { requiresTeamBoardWrite } from "../team-board";
import type { ToolContext } from "../tools/types";
import type { GitHubAppAccess } from "./github-call";
import {
  githubCardPreferences,
  privateProjectReader,
  updatePrivateProjectTitle,
  writePrivateProject,
} from "./github-preview-grants";
import { projectQueries } from "./github-project-read-queries";
import { matchesScope, scanProject, scopeCounter } from "./github-project-scope";
import { type privateProjectView, scopedPrivatePage } from "./github-projects";
import { installationManager, projectBinding } from "./github-projects-api";

const table = schema.projectIntegrations;
const provider = "github-private";
const activeSync = "active";
type Row = typeof table.$inferSelect;
type Context = { orgId: string; projectId: string; actorId: string };
type Dependencies = { db: Database; access: GitHubAppAccess; wrapper: KeyWrapper };
type Item = Awaited<ReturnType<typeof privateProjectView>>["items"][number];
export type PrivatePolicy = {
  audience: "github" | "team";
  members: string[];
  agents: "disabled" | "read" | "inherit";
  scope?: ProjectScope;
  repositories: string[];
  columns?: Record<string, string> | undefined;
};
type Config = PrivatePolicy & {
  statuses?: { id: string; name: string }[];
  manager: string;
  number: number;
  items: Item[];
  revision: string;
};
type Bind = PrivatePolicy & {
  installation: string;
  number: number;
  remoteProject: string;
  mode: "once" | "inbound" | "two-way";
};
const scope = (c: Context) =>
  and(eq(table.orgId, c.orgId), eq(table.projectId, c.projectId), eq(table.provider, provider));
function denied(): never {
  throw Error("project.denied");
}
/**
 * One GitHub project feeds one Tasks project (the table's unique key). Held by another, the choice is refused by name,
 * never as a bare permission error, and never by taking it: that project keeps its private copy.
 */
async function heldElsewhere(db: Pick<Database, "select">, c: Context, input: Bind) {
  const [other] = await db
    .select({ projectId: table.projectId })
    .from(table)
    .where(
      and(
        eq(table.orgId, c.orgId),
        eq(table.provider, provider),
        eq(table.connectionId, input.installation),
        eq(table.remoteProject, input.remoteProject),
      ),
    );
  if (other && other.projectId !== c.projectId) throw Error("project.connected_elsewhere");
}
async function check(db: Database, c: Context) {
  if (!can(await getMembership(db, c.actorId, c.orgId, { fresh: true }), "read")) denied();
  const prefs = await githubCardPreferences(db, c.orgId, c.actorId);
  const p = schema.issueProjects;
  if (
    !(
      await db
        .select({ id: p.id })
        .from(p)
        .where(and(eq(p.orgId, c.orgId), eq(p.id, c.projectId), isNull(p.archivedAt)))
    )[0] ||
    !prefs.privateEnabled ||
    !prefs.privateSyncEnabled
  )
    denied();
}
async function collect(
  { db, access, wrapper }: Dependencies,
  row: Row,
  user: string,
  destinations?: { id: string; name: string }[],
  statuses?: { id: string; name: string }[],
  counter?: ReturnType<typeof scopeCounter>,
  cursors?: Map<string, string>,
) {
  const settings = row.settings as Config;
  const app = access.app();
  if (!app?.clientId) denied();
  const read = privateProjectReader(
    db,
    wrapper,
    { ...access.http, clientSecret: app.clientSecret },
    app.clientId,
    row.orgId,
    user,
    row.connectionId,
  );
  const items = new Map<string, Item>();
  const prior = new Set(settings.items.map((i) => i.id));
  const now = Date.now();
  await scanProject(
    async (cursor) => {
      const allowed = new Set<string>();
      const view = await scopedPrivatePage(
        db,
        access,
        read,
        {
          orgId: row.orgId,
          actorId: settings.manager,
          installation: row.connectionId,
          number: settings.number,
          remoteProject: row.remoteProject,
          ...(cursor ? { cursor } : {}),
        },
        settings.scope,
        (issue, repository) => {
          if (!settings.repositories.includes(repository)) return;
          counter?.add(issue, prior.has(issue.id));
          if (!settings.scope || prior.has(issue.id) || matchesScope(issue, settings.scope, now)) allowed.add(issue.id);
        },
      );
      if (!cursor) {
        destinations?.push(...(view.destinations ?? []).filter((r) => settings.repositories.includes(r.id)));
        statuses?.push(...(view.statuses ?? []));
      }
      return { items: view.items.filter((i) => allowed.has(i.id)), next: view.next };
    },
    (item, cursor) => {
      if (items.has(item.id)) return;
      items.set(item.id, item);
      if (cursor) cursors?.set(item.id, cursor);
    },
  );
  return [...items.values()];
}
export async function configurePrivateSync(deps: Dependencies, c: Context, input: Bind, previewOnly = false) {
  const { db } = deps;
  await requireChangePermission(db, c.actorId, c.orgId, "manage_connectors");
  await check(db, c);
  if (!input.repositories.length || (input.audience === "team" && !input.members.length)) denied();
  // Before reading GitHub's pages: a board taken elsewhere fails at once, with its reason.
  if (!previewOnly) await heldElsewhere(db, c, input);
  if (input.audience === "team") {
    await requireChangePermission(db, c.actorId, c.orgId, "administrator");
    for (const id of input.members) if (!(await getMembership(db, id, c.orgId, { fresh: true }))) denied();
  }
  const settings: Config = {
    scope: input.scope,
    manager: c.actorId,
    number: input.number,
    agents: input.agents,
    audience: input.audience,
    members: input.audience === "team" ? input.members : [],
    repositories: input.repositories,
    columns: input.columns,
    statuses: [],
    items: [],
    revision: crypto.randomUUID(),
  };
  const row: Row = {
    orgId: c.orgId,
    generation: crypto.randomUUID(),
    projectId: c.projectId,
    provider,
    connectionId: input.installation,
    remoteProject: input.remoteProject,
    mode: input.mode,
    settings,
    state: input.mode === "once" ? "completed" : activeSync,
    version: 1,
    lease: null,
    leaseUntil: null,
    nextSync: null,
    cursor: null,
    lastSuccess: null,
    failures: 0,
  };
  const available: { id: string; name: string }[] = [];
  const counter = previewOnly ? scopeCounter(input.scope ?? { kind: "active" }) : undefined;
  settings.items = await collect(deps, row, c.actorId, available, settings.statuses, counter);
  if (Object.keys(input.columns ?? {}).some((id) => !settings.statuses?.some((o) => o.id === id))) denied();
  if (!input.repositories.every((id) => available.some((r) => r.id === id))) denied();
  if (counter) return counter.result();
  row.lastSuccess = new Date();
  if (row.state === activeSync) row.nextSync = new Date(Date.now() + 60000);
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${c.projectId}))`);
    if ((await tx.select({ id: table.projectId }).from(table).where(scope(c)))[0]) denied();
    await heldElsewhere(tx, c, input);
    await tx.insert(table).values(row);
  });
}
const same = (row: Row) =>
  and(
    eq(table.orgId, row.orgId),
    eq(table.projectId, row.projectId),
    eq(table.provider, provider),
    eq(table.connectionId, row.connectionId),
    sql`${table.settings}->>'revision' = ${(row.settings as Config).revision}`,
  );
function delegation(row: Row) {
  const cfg = row.settings as Config;
  return {
    actorId: cfg.manager,
    verify: async (db: Database) => {
      const prefs = await githubCardPreferences(db, row.orgId, cfg.manager);
      if (!prefs.privateEnabled || !prefs.privateSyncEnabled) denied();
      const [valid] = await db
        .select({ id: table.projectId })
        .from(table)
        .where(and(same(row), eq(table.version, row.version), eq(table.failures, 0)));
      if (!valid) denied();
      if (
        cfg.audience === "team" &&
        !can(await getMembership(db, cfg.manager, row.orgId, { fresh: true }), "administrator")
      )
        denied();
    },
  };
}
export async function refreshPrivateSync(deps: Dependencies) {
  const { db } = deps;
  const due = and(eq(table.provider, provider), eq(table.state, activeSync), lte(table.nextSync, new Date()));
  const [row] = await db.select().from(table).where(due).orderBy(asc(table.nextSync)).limit(1);
  if (!row) return;
  const lease = crypto.randomUUID();
  if (
    !(
      await db
        .update(table)
        .set({ lease, nextSync: new Date(Date.now() + 300000) })
        .where(and(same(row), due))
        .returning({ id: table.projectId })
    )[0]
  )
    return;
  const cfg = row.settings as Config;
  const where = and(same(row), eq(table.lease, lease));
  try {
    await check(db, { ...row, actorId: cfg.manager });
    const statuses: { id: string; name: string }[] = [];
    const items = await collect(deps, row, cfg.manager, undefined, statuses);
    await db
      .update(table)
      .set({
        settings: { ...cfg, items, statuses },
        lease: null,
        failures: 0,
        lastSuccess: new Date(),
        nextSync: new Date(Date.now() + 60000),
      })
      .where(where);
  } catch {
    await db
      .update(table)
      .set({ failures: row.failures + 1, lease: null, nextSync: new Date(Date.now() + 60000) })
      .where(where);
  }
}
export function allowedPrivateItems(cfg: PrivatePolicy, saved: Item[], user: string, verified: Item[]) {
  if (cfg.audience === "team") return cfg.members.includes(user) ? saved : [];
  const ids = new Map(verified.map((i) => [i.id, i]));
  return saved.filter((i) => ids.get(i.id)?.url === i.url && ids.get(i.id)?.repository === i.repository);
}
export async function privateBoard(deps: Dependencies, c: Context) {
  const { db } = deps;
  await check(db, c);
  const [row] = await db.select().from(table).where(scope(c));
  if (!row) return null;
  const cfg = row.settings as Config;
  const team = cfg.audience === "team";
  if (team && !cfg.members.includes(c.actorId)) return null;
  await projectBinding(db, { orgId: c.orgId, actorId: cfg.manager, installation: row.connectionId });
  const destinations: { id: string; name: string }[] = [];
  const cursors = new Map<string, string>();
  const verified = team
    ? row.mode === "two-way"
      ? await collect(deps, row, c.actorId, destinations, undefined, undefined, cursors).catch(() => {
          destinations.length = 0;
          return [];
        })
      : []
    : await collect(deps, row, c.actorId, destinations, undefined, undefined, cursors);
  await check(db, c);
  const [latest] = await db.select().from(table).where(same(row));
  if (!latest || latest.version !== row.version || latest.failures || !latest.lastSuccess) return null;
  const manager = await getMembership(db, cfg.manager, c.orgId, { fresh: true });
  if (team && (!manager || !can(manager, "administrator"))) return null;
  const current = new Map(verified.map((i) => [i.id, i]));
  const items = allowedPrivateItems(cfg, (latest.settings as Config).items, c.actorId, verified).map((i) =>
    row.mode === "two-way" && current.get(i.id)?.url === i.url ? (current.get(i.id) ?? i) : i,
  );
  return {
    repositories: destinations.map((d) => d.name),
    state: row.state,
    statuses: ((latest.settings as Config).statuses ?? []).map((o) => ({ ...o, column: cfg.columns?.[o.id] ?? null })),
    items: items.map(({ id, title, status, repository, url }) => {
      const cursor = current.has(id) && row.mode === "two-way" ? cursors.get(id) : undefined;
      return { id, title, status, repository, url, ...(cursor ? { cursor } : {}) };
    }),
    ...(row.state === activeSync && row.mode === "two-way" && destinations.length
      ? {
          editor: {
            installation: row.connectionId,
            number: cfg.number,
            remoteProject: row.remoteProject,
            destinations,
          },
        }
      : {}),
    mode: row.mode,
    audience: cfg.audience,
    agents: cfg.agents,
  };
}

export class PrivateReplyRequired extends Error {}
// The run and its accountable person come from the engine, never from model arguments.
export async function agentPrivateBoard(
  deps: Dependencies,
  ctx: ToolContext,
  projectId: string,
  change?:
    | { kind: "create"; repository: string; title: string; body: string }
    | { kind: "title"; id: string; before: string; title: string }
    | { kind: "state"; id: string; before: string; state: "OPEN" | "CLOSED" },
) {
  const { db, wrapper } = deps,
    { orgId, agentId, runId, channelId } = ctx;
  const a = schema.agents,
    r = schema.agentRuns;
  const [agent] = await db
    .select({ owner: a.ownerUserId, scope: a.scope })
    .from(a)
    .innerJoin(r, and(eq(r.agentId, a.id), eq(r.orgId, a.orgId)))
    .where(
      and(
        eq(a.orgId, orgId),
        eq(a.id, agentId),
        isNull(a.archivedAt),
        eq(r.id, runId),
        eq(r.channelId, channelId),
        eq(r.triggerMessageId, ctx.triggerMessageId),
      ),
    );
  const requester = (await personBehindCall(ctx)) ?? (await routineCreatorOfCall(ctx));
  if (!requester || !agent?.owner || (agent.scope === "personal" && requester !== agent.owner)) denied();
  if (!(await githubCardPreferences(db, orgId, requester)).privateAgentsEnabled) denied();
  const c = { orgId, actorId: requester, projectId };
  const [row] = await db.select().from(table).where(scope(c));
  if (!row) denied();
  const cfg = row.settings as Config;
  if (
    cfg.agents === "disabled" ||
    (change && (cfg.agents !== "inherit" || row.mode !== "two-way" || row.state !== activeSync))
  )
    denied();
  const audience = await audienceOfAnchors(db, orgId, [channelId]);
  if (!audience.length) denied();
  const principals = new Set([requester, agent.owner]);
  let items = cfg.items;
  for (const actorId of principals) {
    const board = await privateBoard(deps, { ...c, actorId });
    if (!board) denied();
    const allowed = new Map(items.map((i) => [i.id, i]));
    items = board.items.filter((i) => {
      const previous = allowed.get(i.id);
      return (
        previous?.url === i.url &&
        (actorId === requester || (previous.title === i.title && previous.status === i.status))
      );
    });
  }
  // Do not give even a partial answer to the shared run when the question can be answered privately.
  for (const actorId of audience) {
    if (principals.has(actorId)) continue;
    const board = await privateBoard(deps, { ...c, actorId }).catch(() => null);
    const visible = new Map(board?.items.map((i) => [i.id, i]));
    if (
      !board ||
      items.some((i) => {
        const match = visible.get(i.id);
        return !match || match.url !== i.url || match.title !== i.title || match.status !== i.status;
      })
    ) {
      if (!change && items.length) throw new PrivateReplyRequired();
      denied();
    }
  }
  const active = async () => {
    if (!(await githubCardPreferences(db, orgId, requester)).privateAgentsEnabled) denied();
    if (change) {
      // A personal project may show an issue that a shared board also manages. Its
      // independent write permission does not replace the shared project's policy.
      const repo = change.kind === "create" ? change.repository : items.find((i) => i.id === change.id)?.repository;
      if (!repo || (await requiresTeamBoardWrite(db, orgId, "issues.write", {}, [repo]))) denied();
    }
    if (
      !(
        await db
          .select({ id: table.projectId })
          .from(table)
          .where(and(same(row), eq(table.version, row.version)))
      )[0]
    )
      denied();
  };
  await active();
  await absorb(db, orgId, runId, { audience, reached: true });
  const audit = async (checkpoint: string) => {
    await db.insert(schema.projectSyncEvents).values({
      orgId,
      provider,
      connectionId: row.connectionId,
      delivery: crypto.randomUUID(),
      actorId: requester,
      resourceId: projectId,
      origin: "agent",
      checkpoint,
      conflict: { agentId, runId },
    });
  };
  await audit(change ? "private-" + change.kind + "-requested" : "private-read");
  if (!change) return items.map(({ id, title, repository, status }) => ({ id, title, repository, status }));
  const clientId = deps.access.app()?.clientId;
  if (!clientId) denied();
  const access = { ...deps.access, http: { ...deps.access.http, clientSecret: deps.access.app()?.clientSecret } };
  const input = {
    ...c,
    [installationManager]: delegation(row),
    installation: row.connectionId,
    number: cfg.number,
    remoteProject: row.remoteProject,
    confirm: true as const,
  };
  const requesterPages = new Map<string, string>();
  let destination = "";
  for (const actorId of principals) {
    await requireChangePermission(db, actorId, orgId, "post");
    const read = privateProjectReader(db, wrapper, access.http, clientId, orgId, actorId, row.connectionId);
    if (change.kind === "create") {
      const result = await read<{
        nodes: ({ id: string; nameWithOwner: string; visibility: string; viewerPermission: string } | null)[];
      }>(projectQueries.PrivateRepositories, { ids: cfg.repositories });
      const repo = result.nodes.find(
        (x) =>
          x &&
          x.nameWithOwner === change.repository &&
          x.visibility === "PRIVATE" &&
          ["ADMIN", "MAINTAIN", "WRITE"].includes(x.viewerPermission),
      );
      if (!repo || !cfg.repositories.includes(repo.id) || (destination && destination !== repo.id)) denied();
      destination = repo.id;
    } else if (
      !(
        await collect(
          deps,
          row,
          actorId,
          undefined,
          undefined,
          undefined,
          actorId === requester ? requesterPages : undefined,
        )
      ).some((i) => i.id === change.id && i.editable && i.title === change.before)
    )
      denied();
  }
  await active();
  if (change.kind !== "create") {
    const item = items.find((i) => i.id === change.id && i.title === change.before);
    if (!item) denied();
    const cursor = requesterPages.get(item.id);
    await updatePrivateProjectTitle(db, access, wrapper, {
      ...(cursor ? { cursor } : {}),
      ...input,
      issueId: item.id,
      url: item.url,
      expectedTitle: item.title,
      title: change.kind === "title" ? change.title : item.title,
      ...(change.kind === "state" ? { issueState: change.state } : {}),
    });
  } else {
    const operationId = sha256(JSON.stringify([runId, projectId, change])).slice(0, 32);
    await writePrivateProject(db, access, wrapper, {
      ...input,
      operationId,
      change: { ...change, repositoryId: destination },
    });
  }
  await audit("private-" + change.kind + "-sent");
  await db.update(table).set({ nextSync: new Date() }).where(same(row));
  return [];
}

// Only the installation check is delegated. Every request still uses the caller's GitHub user credential.
export async function boardAuthority(
  db: Database,
  c: Context,
  target: {
    installation: string;
    remoteProject: string;
    number: number;
    issueId?: string;
    url?: string;
    change?: { kind: string; repositoryId?: string };
  },
  write: boolean,
) {
  const [row] = await db.select().from(table).where(scope(c));
  if (!row || row.connectionId !== target.installation || row.remoteProject !== target.remoteProject) return {};
  const cfg = row.settings as Config;
  await check(db, c);
  if (
    cfg.number !== target.number ||
    row.failures ||
    (write && (row.mode !== "two-way" || row.state !== activeSync)) ||
    (cfg.audience === "team" && !cfg.members.includes(c.actorId))
  )
    denied();
  if (target.change?.kind === "create") {
    if (!target.change.repositoryId || !cfg.repositories.includes(target.change.repositoryId)) denied();
  } else if (!cfg.items.some((i) => i.id === target.issueId && i.url === target.url)) denied();
  return { [installationManager]: delegation(row) };
}

export async function managePrivateSync(
  db: Database,
  c: Context,
  input: { action: "status" } | { action: "sync" | "pause" | "resume" | "disconnect"; revision: string },
) {
  await requireChangePermission(db, c.actorId, c.orgId, "manage_connectors");
  const [row] = await db.select().from(table).where(scope(c));
  if (!row) return null;
  const cfg = row.settings as Config;
  if (input.action === "status")
    return {
      state: row.state,
      mode: row.mode,
      revision: cfg.revision,
      audience: cfg.audience,
      agents: cfg.agents,
      failed: !!row.failures,
    };
  if (input.revision !== cfg.revision) denied();
  if (input.action === "disconnect") {
    await db.delete(table).where(same(row));
    return null;
  }
  if (row.mode === "once" || (input.action === "resume" ? row.state !== "paused" : row.state !== activeSync)) denied();
  const state = input.action === "pause" ? "paused" : activeSync;
  const changed = await db
    .update(table)
    .set({ state, nextSync: state === activeSync ? new Date() : null, lease: null, version: row.version + 1 })
    .where(and(same(row), eq(table.version, row.version)))
    .returning({ id: table.projectId });
  if (!changed.length) denied();
  return null;
}
