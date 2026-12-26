import { and, type Database, type Executor, eq, inArray, isNull, or, schema, sql } from "@agenteschat/db";
import { guardGithubIssue } from "./github-task-matches";
import {
  compareFields,
  enqueueProjectChange,
  type Mode,
  type ProjectContext,
  type ProjectProvider,
  previewProject,
} from "./project-sync";
import {
  directions,
  type Fields,
  importProjectPeople,
  issueChanges,
  mappedTask,
  mappingKey,
  ownedProjectPeople,
  type ProjectMappings,
  verifiedProjectPeople,
} from "./project-sync-fields";
import { importProjectHierarchy } from "./project-sync-hierarchy";
import { queuedTaskFields } from "./project-sync-outbox";
import {
  agreePeople,
  identities,
  identityIds,
  localRelations,
  projectMembers,
  readRelations,
  showRelation,
} from "./project-sync-relations";
import { enqueueIndex } from "./search";

const {
  projectIntegrations: configs,
  projectItemLinks: items,
  taskExternalLinks: links,
  projectSyncEvents: events,
  issues,
  issueCounters,
  issueProjects,
} = schema;
function scopeKey(scope?: import("@agenteschat/live/github").ProjectScope) {
  return scope ? [scope.kind, scope.since, scope.states, scope.sprints, scope.labels] : null;
}
export interface SyncSelection {
  scope?: import("@agenteschat/live/github").ProjectScope;
  projectId: string;
  mode: Mode;
  mappings?: ProjectMappings;
  preview?: string;
  number: number;
  destinations: string[];
  cursor?: string;
}
export type ConflictChoices = Record<string, "local" | "remote" | { merged: string }>;
export interface FieldConflict {
  delivery: string;
  taskId: string;
  fields: ReturnType<typeof compareFields>["conflicts"];
}
export interface TitleProvider extends ProjectProvider {
  setFields?(
    ctx: ProjectContext,
    change: {
      resource: string;
      projectId?: string;
      itemId: string;
      destination: string;
      expected: Fields;
      values: Fields;
      delivery: string;
      cursor?: string;
    },
  ): Promise<void>;
  setTitle?(
    ctx: ProjectContext,
    change: {
      resource: string;
      destination: string;
      expected: string;
      title: string;
      delivery: string;
      cursor?: string;
    },
  ): Promise<void>;
}
const digest = (s: unknown) => new Bun.CryptoHasher("sha256").update(JSON.stringify(s)).digest("hex");
export function projectPageDigest(items: unknown) {
  return digest(items);
}
async function fieldPlan(
  db: Database,
  ctx: ProjectContext,
  mode: Mode,
  mappings: ProjectMappings,
  fields: Fields,
  task: typeof issues.$inferSelect | null | undefined,
  scope: Pick<SyncSelection, "destinations" | "projectId">,
  prior?: typeof links.$inferSelect,
) {
  const { actorId } = ctx;
  const base: Fields = { ...((prior?.base as Fields) ?? {}) };
  const destination = fields.destination ?? "";
  const policy = directions(mappings, destination);
  const remote: Fields = {};
  const relations = await readRelations(db, ctx, scope, fields, mappings, task);
  for (const [key, direction] of Object.entries(policy)) {
    const value = key === "assigneeIds" || key === "parent" ? relations[key] : fields[key];
    if (direction === "off" || value === undefined || (!task && direction === "outbound")) continue;
    remote[key] = value;
  }
  const local = task
    ? {
        ...mappedTask(task, mappings, destination),
        ...(await localRelations(db, ctx, scope.destinations, task, mappings)),
      }
    : remote;
  // Missing membership is unknown on either side. With no baseline only an empty local value is safe to replace.
  if (task && local.parent === undefined) delete remote.parent;
  if (base.parent === undefined && local.parent === null) base.parent = null;
  if (base.assigneeIds === undefined && local.assigneeIds === "[]") base.assigneeIds = "[]";
  const plan = compareFields(mode, policy, base, local, remote);
  if (task && prior && ctx.provider === "github") {
    const allowed = await queuedTaskFields(db, task, prior, actorId, plan.outbound);
    for (const [field, value] of Object.entries(plan.outbound)) {
      if (allowed.has(field)) continue;
      delete plan.outbound[field];
      // Closing an issue is independent of moving a card. Only a confirmed human transition can publish it.
      if (field === "issueState") continue;
      const providerValue = remote[field];
      if (providerValue !== undefined)
        plan.conflicts.push({ field, local: value, remote: providerValue, base: base[field] });
    }
  }
  return { remote, local, plan, relations };
}

/** Bind the displayed plan to its exact viewer, scope and page, including any local edits since preview. */
export async function projectConfirmation(
  db: Database,
  ctx: ProjectContext,
  selection: SyncSelection,
  page: Awaited<ReturnType<typeof previewProject>>,
) {
  const { orgId, provider, connectionId, actorId, version, remoteProject } = ctx;
  const { projectId, number, mode, cursor, mappings = {} } = selection;
  const destinations = [...new Set(selection.destinations)].sort();
  if ((mappings.parent === "both" || mappings.assignees === "both") && (mode !== "two-way" || provider !== "github"))
    return denied();
  const rows = page.items.length
    ? await db
        .select({ link: links, task: issues })
        .from(links)
        .leftJoin(
          issues,
          and(
            eq(issues.orgId, orgId),
            eq(issues.id, links.taskId),
            eq(issues.projectId, projectId),
            eq(issues.restricted, false),
            isNull(issues.channelId),
          ),
        )
        .where(
          and(
            eq(links.orgId, orgId),
            eq(links.provider, provider),
            eq(links.connectionId, connectionId),
            inArray(
              links.resourceId,
              page.items.map((i) => i.id),
            ),
          ),
        )
    : [];
  const byResource = new Map(rows.map((row) => [row.link.resourceId, row]));
  const cardIds = page.items.flatMap(({ fields }) => (fields.itemId ? [fields.itemId] : []));
  const cards = cardIds.length
    ? await db
        .select({ item: items.itemId, resource: items.resourceId })
        .from(items)
        .where(
          and(
            eq(items.orgId, orgId),
            eq(items.provider, provider),
            eq(items.connectionId, connectionId),
            eq(items.remoteProject, remoteProject),
            inArray(items.itemId, cardIds),
          ),
        )
    : [];
  const byCard = new Map(cards.map((c) => [c.item, c.resource]));
  const people = page.items.map(({ fields }): string[] =>
    (mappings.assignees === "inbound" || mappings.assignees === "both") && fields.assigneeIds
      ? JSON.parse(fields.assigneeIds)
      : [],
  );
  const verified = await (mappings.assignees === "both" ? projectMembers : verifiedProjectPeople)(db, orgId, [
    ...new Set(people.flat()),
  ]);
  const accounts = new Map(verified.map((v) => [v.external, v.id]));
  const unresolved = people.map((list) => list.filter((account) => !accounts.has(account)).length);
  const a = schema.issueAssignees;
  const tasks = rows.flatMap(({ task }) => (task ? [task.id] : []));
  const assigned =
    tasks.length && (mappings.assignees === "inbound" || mappings.assignees === "both")
      ? await db
          .select({ id: a.id, person: a.assigneeId, issueId: a.issueId })
          .from(a)
          .where(and(eq(a.orgId, orgId), eq(a.assigneeType, "person"), inArray(a.issueId, tasks)))
          .orderBy(a.id)
      : [];
  const stateChanges = page.items.map((): string | null => null);
  const snapshots: unknown[] = [];
  const changes = await Promise.all(
    page.items.map(async ({ id, fields }, index) => {
      const row = byResource.get(id);
      const draft = fields.draft === "true" && mappings.includeDrafts && fields.destination === null;
      if (
        !fields.title?.trim() ||
        fields.title.length > 256 ||
        !fields.itemId ||
        (!draft && (!fields.destination || !destinations.includes(fields.destination)))
      )
        return "skip";
      const previous = byCard.get(fields.itemId);
      if (previous && previous !== id) return "review";
      if (!row) return "create";
      if (!row.task || row.link.destination !== fields.destination) return "review";
      if (mode === "once") return "skip";
      const { plan, local, remote } = await fieldPlan(db, ctx, mode, mappings, fields, row.task, selection, row.link);
      if (mappings.parent === "both" || mappings.assignees === "both") snapshots[index] = [local, remote];
      if (plan.conflicts.length) return "conflict";
      stateChanges[index] = plan.outbound.issueState ?? null;
      const current = assigned.filter((person) => person.issueId === row.link.taskId);
      const ids = people[index] ?? [];
      const add =
        mappings.assignees === "inbound" &&
        ids.some(
          (external) => accounts.has(external) && !current.some((person) => person.person === accounts.get(external)),
        );
      const remove =
        fields.peopleComplete === "true" &&
        mappings.assignees === "inbound" &&
        ownedProjectPeople((row.link.base as Fields).ownedPeople).some(
          (owned) => !ids.includes(owned.external) && current.some((person) => person.id === owned.id),
        );
      const push = Object.keys(plan.outbound).length > 0,
        pull = Object.keys(plan.inbound).length > 0 || add || remove;
      return push ? (pull ? "both" : "publish") : pull ? "update" : "linked";
    }),
  );
  const preview = digest([
    orgId,
    provider,
    connectionId,
    actorId,
    version,
    remoteProject,
    projectId,
    number,
    mode,
    cursor ?? null,
    destinations,
    scopeKey(selection.scope),
    mappingKey(mappings),
    page.next,
    page.excluded,
    assigned,
    snapshots,
    people.map((list) => list.map((id) => accounts.get(id))),
    page.items.map(({ fields }) => fields.itemId && byCard.get(fields.itemId)),
    page.items,
    changes,
    stateChanges,
    page.items.map(({ id }) => {
      const entry = byResource.get(id);
      return entry && [entry.link.revision, entry.task?.updatedAt];
    }),
  ]);
  return { changes, preview, unresolved, stateChanges };
}

const denied = () => {
  throw new Error("project.denied");
};

/** A connection that ended, a finished one-time import or a disconnected one, no longer holds its GitHub Project. */
const ENDED_STATES = ["completed", "disconnected"];

/**
 * Whether another Tasks project holds this GitHub Project through a connection that has not ended (active or paused).
 * One GitHub Project feeds one Tasks project at a time; an ended connection gives it up, so it can be imported again
 * or synchronized from here or from another project.
 */
export async function projectHeldElsewhere(
  db: Executor,
  scope: { orgId: string; provider: string; connectionId: string },
  remoteProject: string,
  projectId: string,
) {
  const [held] = await db
    .select({ projectId: configs.projectId, state: configs.state })
    .from(configs)
    .where(
      and(
        eq(configs.orgId, scope.orgId),
        eq(configs.provider, scope.provider),
        eq(configs.connectionId, scope.connectionId),
        eq(configs.remoteProject, remoteProject),
      ),
    );
  return !!held && held.projectId !== projectId && !ENDED_STATES.includes(held.state);
}

/**
 * Start (or start again) this project's connection on a confirmed first page. A connection here that ended is replaced
 * by the new mode, project and mapping; one elsewhere that ended gives the GitHub Project up. Its links stay: a task
 * another project holds is never moved, it is skipped as a link to check (`reconcileTitles`). A live connection here
 * stays as it is, and one elsewhere refuses (`project.connected_elsewhere`).
 */
async function claimConnection(
  db: Database,
  scope: { orgId: string; provider: string; connectionId: string },
  row: { projectId: string; remoteProject: string; mode: Mode; settings: unknown },
) {
  const bound = and(
    eq(configs.orgId, scope.orgId),
    eq(configs.provider, scope.provider),
    eq(configs.connectionId, scope.connectionId),
  );
  await db.transaction(async (tx) => {
    const held = await tx
      .select()
      .from(configs)
      .where(and(bound, or(eq(configs.projectId, row.projectId), eq(configs.remoteProject, row.remoteProject))))
      .for("update");
    for (const other of held) {
      if (other.projectId === row.projectId) continue;
      if (!ENDED_STATES.includes(other.state)) throw new Error("project.connected_elsewhere");
      await tx.delete(configs).where(and(bound, eq(configs.projectId, other.projectId)));
    }
    const own = held.find((r) => r.projectId === row.projectId);
    if (own && ENDED_STATES.includes(own.state))
      await tx
        .update(configs)
        .set({
          remoteProject: row.remoteProject,
          mode: row.mode,
          settings: row.settings,
          state: "active",
          cursor: null,
          lease: null,
          leaseUntil: null,
          nextSync: null,
          failures: 0,
        })
        .where(and(bound, eq(configs.projectId, row.projectId), eq(configs.state, own.state)));
    else if (!own)
      await tx
        .insert(configs)
        .values({ ...scope, ...row, state: "active" })
        .onConflictDoNothing();
  });
}

/** Apply one explicitly selected page. Never use task notes, comments or conversation text as provider inputs. */
export async function reconcileTitles(
  db: Database,
  provider: TitleProvider,
  ctx: ProjectContext,
  selection: SyncSelection,
  review?: { deliveries: Set<string>; result: FieldConflict[]; choices?: ConflictChoices },
) {
  const { orgId, actorId, remoteProject, connectionId } = ctx;
  const { projectId, mode, cursor } = selection;
  const scope = { orgId, provider: ctx.provider, connectionId };
  const bound = (t: typeof configs | typeof links | typeof events | typeof items) =>
    and(eq(t.orgId, orgId), eq(t.provider, ctx.provider), eq(t.connectionId, connectionId));
  const config = and(bound(configs), eq(configs.projectId, projectId), eq(configs.state, "active"));
  const mappings = selection.mappings ?? {};
  if (
    ((mappings.parent === "both" || mappings.assignees === "both") &&
      (mode !== "two-way" || ctx.provider !== "github")) ||
    (mappings.publishIssueState && mode !== "two-way") ||
    (mappings.column && mappings.status) ||
    (mappings.defaultDestination && !selection.destinations.includes(mappings.defaultDestination))
  )
    return denied();
  const settings = {
    scope: selection.scope,
    mappings,
    actorId,
    number: selection.number,
    destinations: [...new Set(selection.destinations)].sort(),
  };
  const page = await previewProject(provider, ctx, cursor);
  if (
    selection.preview !== undefined &&
    selection.preview !== (await projectConfirmation(db, ctx, selection, page)).preview
  )
    throw new Error("project.stale");
  if (mode === "two-way" && ((!provider.setTitle && !provider.setFields) || !(await provider.authorize(ctx, "write"))))
    return denied();
  const match = (row: typeof configs.$inferSelect | undefined) =>
    row &&
    row.remoteProject === remoteProject &&
    row.mode === mode &&
    row.version === ctx.version &&
    (!!review || row.cursor === (cursor ?? null)) &&
    JSON.stringify((row.settings as typeof settings).destinations) === JSON.stringify(settings.destinations) &&
    (row.settings as typeof settings).actorId === actorId &&
    (row.settings as typeof settings).number === settings.number &&
    JSON.stringify(scopeKey((row.settings as typeof settings).scope)) === JSON.stringify(scopeKey(settings.scope)) &&
    mappingKey((row.settings as typeof settings).mappings ?? {}) === mappingKey(mappings);
  const activeProject = and(
    eq(issueProjects.orgId, orgId),
    eq(issueProjects.id, projectId),
    isNull(issueProjects.archivedAt),
  );
  if (!(await db.select().from(issueProjects).where(activeProject))[0]) return denied();
  if (!cursor && !review) await claimConnection(db, scope, { projectId, remoteProject, mode, settings });
  const current = async () => match((await db.select().from(configs).where(config))[0]);
  if (!(await current())) return denied();
  const newHierarchy: typeof page.items = [];
  const result = { created: 0, updated: 0, published: 0, conflicts: 0, skipped: 0, next: page.next };
  // Reverted edits can converge without a field diff. Settle their outstanding events
  // through the same locked path as a changed task, but never infer agreement from missing fields.
  const unsettled = new Set(
    (mode === "two-way" && !review && page.items.length
      ? await db
          .selectDistinct({ id: events.resourceId })
          .from(events)
          .where(
            and(
              bound(events),
              inArray(
                events.resourceId,
                page.items.map((item) => item.id),
              ),
              inArray(events.checkpoint, ["queued", "conflict"]),
            ),
          )
      : []
    ).map((row) => row.id),
  );
  for (const { id: resourceId, fields } of page.items) {
    const { title, itemId } = fields;
    const draft = fields.draft === "true" && mappings.includeDrafts && fields.destination === null;
    const destination = fields.destination ?? "";
    if (
      !title?.trim() ||
      title.length > 256 ||
      !itemId ||
      (!draft && (!destination || !settings.destinations.includes(destination)))
    ) {
      result.skipped++;
      continue;
    }
    if (!(await provider.authorize(ctx, "read")) || !(await current())) return denied();
    const link = and(bound(links), eq(links.resourceId, resourceId));
    const [prior] = await db.select().from(links).where(link);
    // Conversion keeps the same provider card. Do not duplicate a linked draft after remote conversion.
    if (!prior && !review && !draft) {
      const membership = and(bound(items), eq(items.remoteProject, remoteProject), eq(items.itemId, itemId));
      const [card] = await db.select().from(items).where(membership);
      if (card && card.resourceId !== resourceId) {
        await db.transaction(async (tx) => {
          if (!match((await tx.select().from(configs).where(config).for("update"))[0])) return denied();
          const draftLink = and(bound(links), eq(links.resourceId, card.resourceId), isNull(links.destination));
          const [old] = await tx.select().from(links).where(draftLink).for("update");
          if (!old) return;
          await guardGithubIssue(tx, orgId, fields.url, old.taskId);
          const task = and(
            eq(issues.orgId, orgId),
            eq(issues.projectId, projectId),
            eq(issues.id, old.taskId),
            eq(issues.restricted, false),
            isNull(issues.channelId),
            isNull(issues.githubUrl),
          );
          if (!(await tx.select().from(issues).where(task).for("update"))[0]) return;
          await tx
            .update(links)
            .set({ resourceId, destination, revision: digest([old.revision, resourceId]) })
            .where(draftLink);
          await tx.update(items).set({ resourceId }).where(membership);
          if (fields.url) await tx.update(issues).set({ githubUrl: fields.url, updatedAt: new Date() }).where(task);
        });
        result.skipped++;
        continue;
      }
    }
    const taskWhere = and(
      eq(issues.orgId, orgId),
      eq(issues.projectId, projectId),
      eq(issues.restricted, false),
      isNull(issues.channelId),
      eq(issues.id, prior?.taskId ?? projectId),
    );
    const task = prior ? (await db.select().from(issues).where(taskWhere))[0] : null;
    if (prior && (!task || (prior.destination ?? "") !== destination || mode === "once")) {
      result.skipped++;
      continue;
    }
    const base = (prior?.base ?? {}) as Fields;
    const { remote, local, plan, relations } = await fieldPlan(db, ctx, mode, mappings, fields, task, selection, prior);
    const people: string[] | undefined =
      mappings.assignees === "inbound" && fields.assigneeIds ? JSON.parse(fields.assigneeIds) : undefined;
    let assignmentsChanged = false;
    if (prior && task && people && !review)
      await db.transaction(async (tx) => {
        if (!match((await tx.select().from(configs).where(config).for("update"))[0])) return denied();
        const [lockedLink] = await tx.select().from(links).where(link).for("update");
        if (lockedLink?.revision !== prior.revision || lockedLink.taskId !== prior.taskId) throw Error("project.stale");
        if (!(await tx.select().from(issues).where(taskWhere).for("update"))[0]) return denied();
        const lockedBase = lockedLink.base as Fields;
        const { owned, changed } = await importProjectPeople(
          tx,
          orgId,
          prior.taskId,
          people,
          fields.peopleComplete === "true",
          lockedBase.ownedPeople,
        );
        if (owned !== lockedBase.ownedPeople)
          await tx
            .update(links)
            .set({ base: { ...lockedBase, ownedPeople: owned } })
            .where(link);
        base.ownedPeople = owned;
        if (changed) {
          assignmentsChanged = true;
          result.updated++;
          await enqueueIndex(tx, { orgId, kind: "issue", sourceId: prior.taskId });
        }
      });
    let outgoing = Object.keys(plan.outbound).length > 0;
    const delivery = digest([
      projectId,
      remoteProject,
      ctx.version,
      resourceId,
      prior?.revision,
      task?.updatedAt,
      remote,
      local,
    ]);
    if (review) {
      if (!prior || !review.deliveries.has(delivery) || !plan.conflicts.length) continue;
      review.result.push({
        delivery,
        taskId: prior.taskId,
        fields: await Promise.all(
          plan.conflicts.map(async (f) => {
            if (f.field !== "assigneeIds" && f.field !== "parent") return f;
            const show = (v: string | null | undefined) => showRelation(db, ctx, selection, f.field, v);
            return {
              field: f.field,
              local: (await show(f.local)) ?? null,
              remote: (await show(f.remote)) ?? null,
              base: await show(f.base),
            };
          }),
        ),
      });
      const choices = review.choices;
      if (!choices) continue;
      if (Object.keys(choices).length !== plan.conflicts.length) throw Error("project.stale");
      for (const { field, local, remote } of plan.conflicts) {
        const choice = choices[field];
        if (choice === "local") plan.outbound[field] = local;
        else if (choice === "remote") plan.inbound[field] = remote;
        else if (field === "description" && typeof choice?.merged === "string" && choice.merged.length <= 50_000) {
          if (choice.merged !== local) plan.inbound[field] = choice.merged;
          if (choice.merged !== remote) plan.outbound[field] = choice.merged;
        } else throw Error("project.stale");
      }
      plan.conflicts.length = 0;
      outgoing = Object.keys(plan.outbound).length > 0;
    }
    if (
      prior &&
      !outgoing &&
      !plan.conflicts.length &&
      !Object.keys(plan.inbound).length &&
      Object.entries(remote).every(([k, v]) => base[k] === v) &&
      !(unsettled.has(resourceId) && Object.entries(local).every(([k, v]) => remote[k] === v))
    )
      continue;
    const event = and(bound(events), eq(events.delivery, delivery));
    await enqueueProjectChange(db, ctx, delivery, resourceId, outgoing ? "local" : "remote");
    if (plan.conflicts.length) {
      await db
        .update(events)
        .set({ checkpoint: "superseded" })
        .where(
          and(
            bound(events),
            eq(events.resourceId, resourceId),
            eq(events.checkpoint, "conflict"),
            sql`${events.delivery}<>${delivery}`,
          ),
        );
      await db
        .update(events)
        .set({ checkpoint: "conflict", conflict: { projectId, cursor: cursor ?? null } })
        .where(and(event, sql`${events.checkpoint} in ('pending','conflict','superseded')`));
      result.conflicts++;
      continue;
    }
    const freshLocal = async (tx: Executor, row: typeof issues.$inferSelect) =>
      digest({
        ...mappedTask(row, mappings, destination),
        ...(await localRelations(tx, ctx, selection.destinations, row, mappings)),
      }) === digest(local) &&
      digest(await readRelations(tx, ctx, selection, fields, mappings, row)) === digest(relations);
    if (outgoing) {
      if (
        (!provider.setTitle && !provider.setFields) ||
        !(await provider.authorize(ctx, "write")) ||
        !(await current())
      )
        return denied();
      const [claim] = await db
        .update(events)
        .set({ checkpoint: "sending", attempts: sql`${events.attempts}+1`, retryAt: new Date(Date.now() + 60000) })
        .where(
          and(
            event,
            sql`(${events.checkpoint}=${review ? "conflict" : "pending"} or (${events.checkpoint}='sending' and ${events.retryAt}<=now()))`,
          ),
        )
        .returning();
      if (!claim) throw new Error("project.pending");
      const [fresh] = await db.select().from(issues).where(taskWhere);
      if (!fresh || fresh.updatedAt.getTime() !== task?.updatedAt.getTime() || !(await freshLocal(db, fresh))) {
        // No request was sent. This delivery is tied to the previous local revision.
        await db
          .update(events)
          .set({ checkpoint: "superseded", retryAt: null })
          .where(and(event, eq(events.checkpoint, "sending"), eq(events.attempts, claim.attempts)));
        return denied();
      }
      const change = { projectId, resource: resourceId, itemId, destination, delivery, ...(cursor ? { cursor } : {}) };
      if (provider.setFields) {
        const expected = { ...remote };
        const values = { ...plan.outbound };
        if (values.assigneeIds !== undefined) {
          if (fields.peopleComplete !== "true" || !fields.assigneeIds || !remote.assigneeIds) return denied();
          const managed = new Set(identityIds(remote.assigneeIds));
          const other = identityIds(fields.assigneeIds).filter((id) => !managed.has(id));
          expected.assigneeIds = fields.assigneeIds;
          values.assigneeIds = identities([...other, ...identityIds(values.assigneeIds)]);
        }
        await provider.setFields(ctx, { ...change, expected, values });
      } else if (provider.setTitle && plan.outbound.title && Object.keys(plan.outbound).length === 1)
        await provider.setTitle(ctx, { ...change, expected: title, title: plan.outbound.title });
      else return denied();
    }
    if (!(await provider.authorize(ctx, "read"))) return denied();
    const resolved = { ...base, ...remote, ...plan.outbound };
    await db.transaction(async (tx) => {
      const [locked] = await tx.select().from(configs).where(config).for("update");
      if (!match(locked) || !(await tx.select().from(issueProjects).where(activeProject).for("update"))[0])
        return denied();
      const [existing] = await tx.select().from(links).where(link).for("update");
      if (existing?.revision !== prior?.revision) throw new Error("project.stale");
      let taskId = prior?.taskId;
      if (!taskId) {
        await guardGithubIssue(tx, orgId, fields.url);
        const [counter] = await tx
          .insert(issueCounters)
          .values({ orgId, last: 1 })
          .onConflictDoUpdate({ target: issueCounters.orgId, set: { last: sql`${issueCounters.last}+1` } })
          .returning();
        if (!counter) throw new Error("project.counter");
        taskId = Bun.randomUUIDv7();
        await tx.insert(issues).values({
          orgId,
          projectId,
          id: taskId,
          number: counter.last,
          title,
          ...(await issueChanges(tx, orgId, remote)),
          ...(fields.url ? { githubUrl: fields.url } : {}),
          source: { type: "webhook", provider: ctx.provider },
          createdByType: "person",
          createdById: actorId,
        });
        if (people)
          resolved.ownedPeople = (
            await importProjectPeople(tx, orgId, taskId, people, fields.peopleComplete === "true")
          ).owned;
        if (mappings.assignees === "both" && remote.assigneeIds)
          resolved.ownedPeople = await agreePeople(tx, orgId, taskId, remote.assigneeIds, {}, false);
        if (mappings.parent === "both" && fields.parent) newHierarchy.push({ id: resourceId, fields });
        await tx.insert(links).values({
          ...scope,
          resourceId,
          taskId,
          destination: destination || null,
          base: resolved,
          revision: delivery,
        });
        result.created++;
      } else {
        const [row] = await tx.select().from(issues).where(taskWhere).for("update");
        if (!row || row.updatedAt.getTime() !== task?.updatedAt.getTime() || !(await freshLocal(tx, row)))
          throw new Error("project.stale");
        if (
          plan.inbound.parent &&
          !(await importProjectHierarchy(tx, ctx, projectId, [{ id: resourceId, fields }], {
            taskId,
            previous: row.parentIssueId,
          }))
        )
          throw Error("project.stale");
        if (Object.keys(plan.inbound).length) {
          await tx
            .update(issues)
            .set({
              ...(await issueChanges(tx, orgId, plan.inbound, row.labels)),
              ...(plan.inbound.parent === null ? { parentIssueId: null } : {}),
              updatedAt: new Date(),
            })
            .where(taskWhere);
          if (!assignmentsChanged) result.updated++;
        }
        if (outgoing) result.published++;
        const tracked = (existing?.base as Fields | undefined)?.ownedPeople;
        if (tracked) resolved.ownedPeople = tracked;
        if (mappings.assignees === "both" && remote.assigneeIds && resolved.assigneeIds)
          resolved.ownedPeople = await agreePeople(
            tx,
            orgId,
            taskId,
            resolved.assigneeIds,
            base,
            review?.choices?.assigneeIds === "remote",
          );
        if (Object.entries(resolved).some(([k, v]) => base[k] !== v))
          await tx.update(links).set({ base: resolved, revision: delivery }).where(link);
      }
      if (!prior || Object.keys(plan.inbound).length)
        await enqueueIndex(tx, { orgId, kind: "issue", sourceId: taskId });
      const itemFields = { ...resolved };
      delete itemFields.ownedPeople;
      await tx
        .insert(items)
        .values({ ...scope, remoteProject, itemId, resourceId, fields: itemFields })
        .onConflictDoUpdate({
          target: [items.orgId, items.provider, items.connectionId, items.remoteProject, items.itemId],
          set: { fields: itemFields, resourceId },
        });
      await tx.update(events).set({ checkpoint: "done", retryAt: null }).where(event);
      if (prior)
        await tx
          .update(events)
          .set({ checkpoint: "superseded" })
          .where(
            and(
              bound(events),
              eq(events.resourceId, resourceId),
              sql`${events.checkpoint} in ('queued','conflict','sending')`,
            ),
          );
    });
  }
  if (!(await provider.authorize(ctx, "read"))) return denied();
  if (review) return result;
  await db.transaction(async (tx) => {
    if (!match((await tx.select().from(configs).where(config).for("update"))[0])) return denied();
    if (mappings.parent === "inbound") await importProjectHierarchy(tx, ctx, projectId, page.items);
    if (newHierarchy.length) await importProjectHierarchy(tx, ctx, projectId, newHierarchy, "initial");
    await tx
      .update(configs)
      .set({
        cursor: page.next ?? null,
        lastSuccess: new Date(),
        state: mode === "once" && !page.next ? "completed" : "active",
      })
      .where(config);
  });
  return result;
}
