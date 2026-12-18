import { and, type Executor, eq, inArray, isNull, schema } from "@agenteschat/db";
import type { ProjectContext } from "./project-sync";
import type { Fields } from "./project-sync-fields";

/** Run after inserting the page with the integration locked. A local hierarchy always takes precedence.
 * Require both external links, both card memberships and the exact repositories witnessed in the same read. */
export async function importProjectHierarchy(
  tx: Executor,
  ctx: ProjectContext,
  projectId: string,
  page: { id: string; fields: Fields }[],
) {
  const { taskExternalLinks: links, projectItemLinks: items, issues } = schema;
  const edges = page.flatMap(({ id, fields }) =>
    fields.parent && fields.parentDestination && fields.destination && fields.parent !== id
      ? [{ child: id, parent: fields.parent, from: fields.destination, to: fields.parentDestination }]
      : [],
  );
  if (!edges.length) return 0;
  const { orgId, connectionId, provider, remoteProject } = ctx;
  const data = await tx
    .select({ resource: links.resourceId, destination: links.destination, id: issues.id, parent: issues.parentIssueId })
    .from(links)
    .innerJoin(
      items,
      and(
        eq(items.orgId, links.orgId),
        eq(items.provider, links.provider),
        eq(items.connectionId, links.connectionId),
        eq(items.resourceId, links.resourceId),
        eq(items.remoteProject, remoteProject),
      ),
    )
    .innerJoin(
      issues,
      and(
        eq(links.taskId, issues.id),
        eq(issues.orgId, orgId),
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
          edges.flatMap((e) => [e.child, e.parent]),
        ),
      ),
    )
    .orderBy(issues.id)
    .for("update");
  const byResource = new Map(data.map((row) => [row.resource, row]));
  const byId = new Map(data.map((row) => [row.id, row]));
  let attached = 0;
  for (const edge of edges) {
    const child = byResource.get(edge.child),
      parent = byResource.get(edge.parent);
    if (!child || !parent || child.parent || child.destination !== edge.from || parent.destination !== edge.to)
      continue;
    const visited = new Set<string>([child.id]);
    let cursor: string | null = parent.id;
    while (cursor && !visited.has(cursor) && visited.size < 100) {
      visited.add(cursor);
      const found = byId.get(cursor);
      if (found) {
        cursor = found.parent;
        continue;
      }
      const [next]: { id: string; parent: string | null }[] = await tx
        .select({ id: issues.id, parent: issues.parentIssueId })
        .from(issues)
        .where(
          and(
            eq(issues.id, cursor),
            eq(issues.orgId, orgId),
            eq(issues.projectId, projectId),
            eq(issues.restricted, false),
            isNull(issues.channelId),
          ),
        )
        .for("update");
      if (!next) break;
      cursor = next.parent;
    }
    if (cursor) continue;
    await tx
      .update(issues)
      .set({ parentIssueId: parent.id })
      .where(and(eq(issues.orgId, orgId), eq(issues.id, child.id), isNull(issues.parentIssueId)));
    child.parent = parent.id;
    attached++;
  }
  return attached;
}
