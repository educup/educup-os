import { and, type Executor, eq, inArray, schema } from "@agenteschat/db";
import { directions, type Fields, issueStateFor, mappedTask, type ProjectMappings } from "./project-sync-fields";

const { issues, projectIntegrations: configs, taskExternalLinks: links, projectSyncEvents: events } = schema;
type Task = typeof issues.$inferSelect;
type Link = typeof links.$inferSelect;
// Bind each authorized write to the exact field, local edit, connection and remote baseline.
// A later agent edit, even to the same text, cannot borrow this permission.
function key(task: Task, link: Link, field: string, value: string | null) {
  return new Bun.CryptoHasher("sha256")
    .update(
      JSON.stringify(["edit", task.id, task.projectId, link.resourceId, link.revision, task.updatedAt, field, value]),
    )
    .digest("hex");
}

export async function queueTaskFields(
  tx: Executor,
  task: Task,
  actor: { type: string; id: string },
  patch: Partial<Task>,
  previousExplicitStatus?: string,
) {
  if (!task.projectId || task.channelId || task.restricted || actor.type !== "person" || patch.projectId !== undefined)
    return;
  const [bound] = await tx
    .select({ link: links, settings: configs.settings })
    .from(links)
    .innerJoin(
      configs,
      and(
        eq(links.orgId, configs.orgId),
        eq(links.connectionId, configs.connectionId),
        eq(links.provider, configs.provider),
        eq(configs.projectId, task.projectId),
        eq(configs.mode, "two-way"),
        eq(configs.state, "active"),
      ),
    )
    .where(and(eq(links.taskId, task.id), eq(links.orgId, task.orgId), eq(links.provider, "github")));
  if (!bound) return;
  const { actorId, mappings = {} } = bound.settings as { actorId: string; mappings?: ProjectMappings };
  if (actorId !== actor.id) return;
  const link = bound.link;
  if (!link.destination && !mappings.includeDrafts) return;
  const policy = directions(mappings, bound.link.destination ?? "");
  const changes = mappedTask(task, mappings, bound.link.destination ?? "");
  const edits = Object.entries(changes).flatMap(([field, value]) => {
    if (field === "issueState" && (!previousExplicitStatus || issueStateFor(previousExplicitStatus) === value))
      return [];
    const source = field.startsWith("label:")
      ? "labels"
      : field === "column"
        ? "columnId"
        : field === "issueState"
          ? "status"
          : field;
    if (!Object.hasOwn(patch, source) || !["both", "outbound"].includes(policy[field] ?? "off")) return [];
    return [
      {
        orgId: task.orgId,
        provider: link.provider,
        connectionId: link.connectionId,
        actorId,
        delivery: key(task, link, field, value),
        resourceId: link.resourceId,
        origin: "local",
        checkpoint: "queued",
      },
    ];
  });
  if (edits.length) await tx.insert(events).values(edits).onConflictDoNothing();
}
export async function queuedTaskFields(tx: Executor, task: Task, link: Link, actorId: string, values: Fields) {
  const keys = new Map(Object.entries(values).map(([field, v]) => [key(task, link, field, v), field]));
  if (!keys.size) return new Set<string>();
  const rows = await tx
    .select({ delivery: events.delivery })
    .from(events)
    .where(
      and(
        eq(events.orgId, task.orgId),
        eq(events.provider, link.provider),
        eq(events.connectionId, link.connectionId),
        eq(events.actorId, actorId),
        eq(events.checkpoint, "queued"),
        inArray(events.delivery, [...keys.keys()]),
      ),
    );
  return new Set(rows.map((r) => keys.get(r.delivery)));
}
