import { and, type Database, eq, isNull, schema, sql } from "@agenteschat/db";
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
  type ProjectMappings,
} from "./project-sync-fields";
import { importProjectHierarchy } from "./project-sync-hierarchy";
import { queuedTaskFields } from "./project-sync-outbox";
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
export interface SyncSelection {
  projectId: string;
  mode: Mode;
  mappings?: ProjectMappings;
  preview?: string;
  number: number;
  destinations: string[];
  cursor?: string;
}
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
const denied = () => {
  throw new Error("project.denied");
};

/** Apply one explicitly selected page. Never use task notes, comments or conversation text as provider inputs. */
export async function reconcileTitles(
  db: Database,
  provider: TitleProvider,
  ctx: ProjectContext,
  selection: SyncSelection,
  review?: { deliveries: Set<string>; result: FieldConflict[]; choices?: Record<string, "local" | "remote"> },
) {
  const { orgId, actorId, remoteProject, connectionId } = ctx;
  const { projectId, mode, cursor } = selection;
  const scope = { orgId, provider: ctx.provider, connectionId };
  const bound = (t: typeof configs | typeof links | typeof events | typeof items) =>
    and(eq(t.orgId, orgId), eq(t.provider, ctx.provider), eq(t.connectionId, connectionId));
  const config = and(bound(configs), eq(configs.projectId, projectId), eq(configs.state, "active"));
  const mappings = selection.mappings ?? {};
  if (
    (mappings.column && mappings.status) ||
    (mappings.defaultDestination && !selection.destinations.includes(mappings.defaultDestination))
  )
    return denied();
  const settings = {
    mappings,
    actorId,
    number: selection.number,
    destinations: [...new Set(selection.destinations)].sort(),
  };
  const page = await previewProject(provider, ctx, cursor);
  if (selection.preview !== undefined && selection.preview !== digest(page.items)) throw new Error("project.stale");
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
    mappingKey((row.settings as typeof settings).mappings ?? {}) === mappingKey(mappings);
  const activeProject = and(
    eq(issueProjects.orgId, orgId),
    eq(issueProjects.id, projectId),
    isNull(issueProjects.archivedAt),
  );
  if (!(await db.select().from(issueProjects).where(activeProject))[0]) return denied();
  if (!cursor && !review)
    await db
      .insert(configs)
      .values({ ...scope, remoteProject, projectId, mode, settings, state: "active" })
      .onConflictDoNothing();
  const current = async () => match((await db.select().from(configs).where(config))[0]);
  if (!(await current())) return denied();
  const result = { created: 0, updated: 0, published: 0, conflicts: 0, skipped: 0, next: page.next };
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
    const policy = directions(mappings, destination);
    const remote: Fields = {};
    for (const [key, direction] of Object.entries(policy)) {
      const value = fields[key];
      if (direction === "off" || value === undefined || (!task && direction === "outbound")) continue;
      remote[key] = value;
    }
    const local = task ? mappedTask(task, mappings, destination) : remote;
    const people: string[] =
      mappings.assignees === "inbound" && fields.assigneeIds ? JSON.parse(fields.assigneeIds) : [];
    if (prior && task && people.length && !review)
      await db.transaction(async (tx) => {
        if (!match((await tx.select().from(configs).where(config).for("update"))[0])) return denied();
        if ((await tx.select().from(issues).where(taskWhere).for("update"))[0])
          await importProjectPeople(tx, orgId, prior.taskId, people);
      });
    const plan = compareFields(mode, policy, base, local, remote);
    if (task && prior && ctx.provider === "github") {
      const allowed = await queuedTaskFields(db, task, prior, actorId, plan.outbound);
      for (const [field, value] of Object.entries(plan.outbound)) {
        if (allowed.has(field)) continue;
        delete plan.outbound[field];
        const providerValue = remote[field];
        if (providerValue !== undefined)
          plan.conflicts.push({ field, local: value, remote: providerValue, base: base[field] });
      }
    }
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
      review.result.push({ delivery, taskId: prior.taskId, fields: plan.conflicts });
      const choices = review.choices;
      if (!choices) continue;
      if (Object.keys(choices).length !== plan.conflicts.length) throw Error("project.stale");
      for (const { field, local, remote } of plan.conflicts) {
        if (choices[field] === "local") plan.outbound[field] = local;
        else if (choices[field] === "remote") plan.inbound[field] = remote;
        else throw Error("project.stale");
      }
      plan.conflicts.length = 0;
      outgoing = Object.keys(plan.outbound).length > 0;
    }
    if (
      prior &&
      !outgoing &&
      !plan.conflicts.length &&
      !Object.keys(plan.inbound).length &&
      Object.entries(remote).every(([k, v]) => base[k] === v)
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
      if (!fresh || digest(mappedTask(fresh, mappings, destination)) !== digest(local)) return denied();
      const change = { resource: resourceId, itemId, destination, delivery, ...(cursor ? { cursor } : {}) };
      if (provider.setFields) await provider.setFields(ctx, { ...change, expected: remote, values: plan.outbound });
      else if (provider.setTitle && plan.outbound.title && Object.keys(plan.outbound).length === 1)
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
        await tx.insert(links).values({
          ...scope,
          resourceId,
          taskId,
          destination: destination || null,
          base: resolved,
          revision: delivery,
        });
        await importProjectPeople(tx, orgId, taskId, people);
        result.created++;
      } else {
        const [row] = await tx.select().from(issues).where(taskWhere).for("update");
        if (!row || digest(mappedTask(row, mappings, destination)) !== digest(local)) throw new Error("project.stale");
        if (Object.keys(plan.inbound).length) {
          await tx
            .update(issues)
            .set({ ...(await issueChanges(tx, orgId, plan.inbound, row.labels)), updatedAt: new Date() })
            .where(taskWhere);
          result.updated++;
        }
        if (outgoing) result.published++;
        if (Object.entries(resolved).some(([k, v]) => base[k] !== v))
          await tx.update(links).set({ base: resolved, revision: delivery }).where(link);
      }
      if (!prior || Object.keys(plan.inbound).length)
        await enqueueIndex(tx, { orgId, kind: "issue", sourceId: taskId });
      await tx
        .insert(items)
        .values({ ...scope, remoteProject, itemId, resourceId, fields: resolved })
        .onConflictDoUpdate({
          target: [items.orgId, items.provider, items.connectionId, items.remoteProject, items.itemId],
          set: { fields: resolved, resourceId },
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
