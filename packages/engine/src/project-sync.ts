import { type Executor, schema } from "@agenteschat/db";

export type Mode = "once" | "inbound" | "two-way";
type Value = string | null;
type Fields = Record<string, Value>;
type Direction = "inbound" | "outbound" | "both" | "off";
export interface ProjectContext {
  orgId: string;
  connectionId: string;
  provider: string;
  remoteProject: string;
  actorId: string;
  version: number;
}
export interface ProjectProvider {
  id: string;
  capabilities: { destination: boolean; drafts: boolean; webhooks: boolean; comments: boolean };
  authorize(ctx: ProjectContext, operation: "read" | "write"): Promise<boolean>;
  items(
    ctx: ProjectContext,
    cursor?: string,
  ): Promise<{ items: { id: string; fields: Fields }[]; next?: string; excluded?: number }>;
}

export function destination(
  provider: ProjectProvider,
  allowed: string[],
  choice: string | null,
  fallback: string | null,
  policy: "local" | "draft" | "required",
) {
  if (!provider.capabilities.destination) return { kind: "project" } as const;
  const id = choice ?? fallback ?? (allowed.length === 1 ? allowed[0] : null);
  if (id) return { kind: allowed.includes(id) ? "selected" : "denied", id } as const;
  return { kind: policy === "draft" && !provider.capabilities.drafts ? "required" : policy } as const;
}

/** Omitted values mean unknown. Only a mapped, explicit null can clear a field. */
export function compareFields(
  mode: Mode,
  mappings: Record<string, Direction>,
  base: Fields,
  local: Fields,
  remote: Fields,
) {
  const inbound: Fields = Object.create(null),
    outbound: Fields = Object.create(null);
  const conflicts: { field: string; base: Value | undefined; local: Value; remote: Value }[] = [];
  for (const [field, direction] of Object.entries(mappings)) {
    const l = local[field],
      r = remote[field],
      b = base[field];
    if (direction === "off" || l === undefined || r === undefined || l === r) continue;
    const pull = direction !== "outbound",
      push = mode === "two-way" && direction !== "inbound";
    if (pull && push && l !== b && r !== b) conflicts.push({ field, base: b, local: l, remote: r });
    else if (pull && (!push || l === b)) inbound[field] = r;
    else if (push) outbound[field] = l;
  }
  return { inbound, outbound, conflicts };
}

/** Read-only, bounded preview. A caller must present the continuation before confirming a partial page. */
export async function previewProject(provider: ProjectProvider, ctx: ProjectContext, cursor?: string) {
  if (ctx.provider !== provider.id || !(await provider.authorize(ctx, "read"))) throw new Error("project.denied");
  const page = await provider.items(ctx, cursor);
  if (!(await provider.authorize(ctx, "read"))) throw new Error("project.denied");
  return { ...page, version: ctx.version, items: [...new Map(page.items.map((item) => [item.id, item])).values()] };
}

/** Use the task transaction. A duplicate delivery cannot start a second operation. */
export async function enqueueProjectChange(
  tx: Executor,
  ctx: ProjectContext,
  delivery: string,
  resourceId: string,
  origin: "local" | "remote",
) {
  const { orgId, provider, connectionId, actorId } = ctx;
  const inserted = await tx
    .insert(schema.projectSyncEvents)
    .values({ orgId, provider, connectionId, actorId, delivery, resourceId, origin, checkpoint: "pending" })
    .onConflictDoNothing()
    .returning({ id: schema.projectSyncEvents.delivery });
  return inserted.length === 1;
}
