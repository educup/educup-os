import { and, type Executor, eq, inArray, isNull, schema } from "@agenteschat/db";
import type { ProjectContext } from "./project-sync";
import { type Fields, importProjectPeople, type ProjectMappings, verifiedProjectPeople } from "./project-sync-fields";

const {
  taskExternalLinks: links,
  projectItemLinks: items,
  issues,
  accounts,
  issueAssignees: a,
  organizationMembers: members,
} = schema;
type Task = typeof issues.$inferSelect;
type Scope = Pick<ProjectContext, "provider" | "orgId" | "remoteProject" | "connectionId">;
type Membership = { projectId: string; destinations: readonly string[] };

/** Resolve a public relationship only through a live card of this exact project and installation.
 * A local-only, restricted, channel or draft task is unknown, never a request to unlink. */
export async function relationTarget(
  tx: Executor,
  ctx: Scope,
  scope: Membership,
  which: { resource: string } | { taskId: string },
) {
  if (!scope.destinations.length) return null;
  const [row] = await tx
    .select({
      taskId: issues.id,
      resource: links.resourceId,
      destination: links.destination,
      item: items.itemId,
      number: issues.number,
      title: issues.title,
    })
    .from(links)
    .innerJoin(
      items,
      and(
        eq(items.orgId, links.orgId),
        eq(items.provider, links.provider),
        eq(items.connectionId, links.connectionId),
        eq(items.resourceId, links.resourceId),
        eq(items.remoteProject, ctx.remoteProject),
      ),
    )
    .innerJoin(
      issues,
      and(
        eq(issues.id, links.taskId),
        eq(issues.orgId, ctx.orgId),
        eq(issues.projectId, scope.projectId),
        eq(issues.restricted, false),
        isNull(issues.channelId),
      ),
    )
    .where(
      and(
        eq(links.orgId, ctx.orgId),
        eq(links.provider, ctx.provider),
        eq(links.connectionId, ctx.connectionId),
        inArray(links.destination, [...scope.destinations]),
        "taskId" in which ? eq(links.taskId, which.taskId) : eq(links.resourceId, which.resource),
      ),
    )
    .limit(1);
  return row?.destination ? { ...row, destination: row.destination } : null;
}

export const identities = (ids: readonly string[]) => JSON.stringify([...new Set(ids)].sort());
export function identityIds(value: string | null | undefined): string[] {
  const ids: unknown = value ? JSON.parse(value) : [];
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || !/^\d+$/.test(id)))
    throw Error("project.stale");
  return [...new Set<string>(ids)].sort();
}

/** A public assignment is reversible only when both sides of the linked identity are unique.
 * A login, display name or matching email address is never sufficient. */
export async function projectMembers(tx: Executor, orgId: string, external: string[]) {
  const people = await verifiedProjectPeople(tx, orgId, external);
  if (!people.length) return [];
  const linked = await tx
    .select({ person: accounts.userId, external: accounts.accountId })
    .from(accounts)
    .where(
      and(
        eq(accounts.providerId, "github"),
        inArray(
          accounts.userId,
          people.map((v) => v.id),
        ),
      ),
    );
  const duplicate = new Set<string>();
  const ids = new Set<string>();
  for (const row of linked) {
    if (ids.has(row.person)) duplicate.add(row.person);
    ids.add(row.person);
  }
  return people.filter((p) => !duplicate.has(p.id) && /^\d+$/.test(p.external));
}

async function assignments(tx: Executor, orgId: string, taskId: string) {
  const rows = await tx
    .select({ id: a.id, person: a.assigneeId, external: accounts.accountId })
    .from(a)
    .innerJoin(accounts, and(eq(accounts.userId, a.assigneeId), eq(accounts.providerId, "github")))
    .innerJoin(members, and(eq(members.orgId, orgId), eq(members.userId, a.assigneeId)))
    .where(and(eq(a.orgId, orgId), eq(a.issueId, taskId), eq(a.assigneeType, "person")))
    .orderBy(a.id);
  const verified = await projectMembers(
    tx,
    orgId,
    rows.map((r) => r.external),
  );
  return rows.filter((row) => verified.some((v) => v.id === row.person && v.external === row.external));
}

export async function localRelations(
  tx: Executor,
  ctx: Scope,
  destinations: readonly string[],
  task: Task,
  m: ProjectMappings,
) {
  const values: Fields = {};
  if (!task.projectId || task.restricted || task.channelId || ctx.provider !== "github") return values;
  if (m.assignees === "both")
    values.assigneeIds = identities((await assignments(tx, ctx.orgId, task.id)).map((a) => a.external));
  if (m.parent === "both") {
    if (!task.parentIssueId) values.parent = null;
    else {
      const identity = await relationTarget(
        tx,
        ctx,
        { projectId: task.projectId, destinations },
        { taskId: task.parentIssueId },
      );
      if (identity && identity.taskId !== task.id) values.parent = identity.resource;
    }
  }
  return values;
}

/** Use the same membership check as outgoing edits. Redacted/truncated fields do not authorize a write. */
export async function readRelations(
  tx: Executor,
  ctx: ProjectContext,
  scope: Membership,
  fields: Fields,
  m: ProjectMappings,
  task?: Task | null,
) {
  const remote: Fields = {};
  if (ctx.provider !== "github" || !fields.destination) return remote;
  if (m.assignees === "both" && fields.assigneeIds && fields.peopleComplete === "true") {
    const people = await projectMembers(tx, ctx.orgId, identityIds(fields.assigneeIds));
    remote.assigneeIds = identities(people.map((p) => p.external));
  }
  if (m.parent === "both") {
    if (fields.parent === null) remote.parent = null;
    else if (fields.parent && fields.parentDestination && task) {
      const parent = await relationTarget(tx, ctx, scope, { resource: fields.parent });
      if (parent && parent.taskId !== task.id && parent.destination === fields.parentDestination)
        remote.parent = fields.parent;
    }
  }
  return remote;
}

/** Only the verified rows actually agreed by the two sides are owned. A new local assignment stays local
 * until the connector publishes it, or an administrator explicitly picks the remote list during review. */
export async function agreePeople(
  tx: Executor,
  orgId: string,
  taskId: string,
  expected: string,
  prior: Fields,
  review: boolean,
) {
  const selected = identityIds(expected);
  const before = identityIds(prior.assigneeIds);
  const owned = (await assignments(tx, orgId, taskId)).filter((row) => review || before.includes(row.external));
  await importProjectPeople(tx, orgId, taskId, selected, true, JSON.stringify(owned));
  const after = await assignments(tx, orgId, taskId);
  if (identities(after.map((p) => p.external)) !== expected) throw Error("project.stale");
  return JSON.stringify(after);
}

export async function showRelation(
  tx: Executor,
  ctx: ProjectContext,
  scope: Membership,
  field: string,
  value: string | null | undefined,
) {
  if (!value) return value;
  if (field === "parent") {
    const parent = await relationTarget(tx, ctx, scope, { resource: value });
    return parent ? `#${parent.number} · ${parent.title}` : null;
  }
  if (field !== "assigneeIds") return value;
  const people = await projectMembers(tx, ctx.orgId, identityIds(value));
  if (!people.length) return null;
  const names = await tx
    .select({ name: schema.users.name })
    .from(schema.users)
    .where(
      inArray(
        schema.users.id,
        people.map((p) => p.id),
      ),
    )
    .orderBy(schema.users.name);
  return names.map((row) => row.name).join(", ");
}
