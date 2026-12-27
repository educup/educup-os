import { and, eq, isNull, schema, sql, type Transaction } from "@agenteschat/db";
import { publishMessageCreated } from "../events";
import { lockForumPost, saveForumPost } from "../forum";
import { type Installation, links, type Settings, scoped } from "./policy";
import type { Effects } from "./projection";

// Only roots created by a reviewed native escalation have this relation. An existing
// imported app remains the single writer of its signed resolution and PUT callback.
export async function reflectResolution(
  tx: Transaction,
  s: Installation,
  settings: Settings,
  externalId: string,
  before: string | undefined,
  state: string,
  effects: Effects,
) {
  if (!before || (before === "closed") === (state === "closed") || !settings.escalationChannels.length) return;
  const { channels: c, messages: m } = schema;
  const targets = await tx
    .select({ id: m.id, channelId: m.channelId })
    .from(links)
    .innerJoin(m, and(sql`${m.id}::text=${links.targetId}`, eq(m.orgId, links.orgId)))
    .innerJoin(c, and(eq(c.id, m.channelId), eq(c.orgId, m.orgId)))
    .where(
      and(
        scoped(links, s),
        eq(links.kind, "managed_forum"),
        eq(links.externalId, externalId),
        eq(c.layout, "forum"),
        eq(c.visibility, "private"),
        isNull(m.deletedAt),
        isNull(m.threadId),
      ),
    );
  for (const { id, channelId } of targets) {
    if (!settings.escalationChannels.includes(channelId)) continue;
    const scope = { orgId: s.orgId, channelId };
    const current = await lockForumPost(tx, scope, id).catch(() => null);
    if (!current || current.root.authorType !== "person" || current.post.externalId || current.post.resolvePending)
      continue;
    const post = current.post;
    if (state === "closed") {
      if (post.status === "resolved") continue;
      post.status = "resolved";
    } else {
      if (post.status !== "resolved") continue;
      post.status = "open";
      post.solutionId = null;
    }
    const view = await saveForumPost(tx, scope, id, post);
    effects.push(async (deps) => {
      if (deps.pubsub) await publishMessageCreated(deps.pubsub, view, { activity: false });
    });
  }
}
