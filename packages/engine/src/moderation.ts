import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, inArray, schema } from "@agenteschat/db";
import { recordAudit } from "./audit";
import { requireChannelAccess } from "./channels";
import { isConfidential } from "./confidential";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishOrgEvent } from "./events";
import { deleteMessage } from "./message-deletion";
import { readableBody } from "./message-preview";
import { getMessageFor } from "./messages";
import { announceMembers, can, getMembership, requirePermission } from "./organizations";
import { requirePersonalCardRead } from "./personal-agents/activity";

const {
  moderationReports: reports,
  moderationBlocks: blocks,
  moderationSuspensions: suspended,
  users,
  organizationMembers: members,
} = schema;
type Deps = { db: Database; pubsub: PubSub };

export async function reportAbuse(
  db: Database,
  actor: string,
  orgId: string,
  input: { userId?: string; messageId?: string; reason: string },
) {
  await requirePermission(db, actor, orgId, "read");
  const reason = input.reason.trim();
  if (!reason || reason.length > 1000 || !!input.messageId === !!input.userId)
    throw new ValidationError("Choose one target and give a reason");
  let userId = input.userId ?? null;
  if (input.messageId) {
    const m = await getMessageFor(db, orgId, input.messageId, actor);
    if (!m || m.deletedAt) throw new NotFoundError("Message not found");
    await requireChannelAccess(db, actor, orgId, m.channelId, { fresh: true });
    await requirePersonalCardRead(db, orgId, m, actor);
    userId = m.authorUserId;
  } else if (!userId || !(await getMembership(db, userId, orgId, { fresh: true })))
    throw new NotFoundError("Member not found");
  if (userId === actor) throw new ValidationError("Cannot report yourself");
  await db.insert(reports).values({ orgId, reporterId: actor, userId, messageId: input.messageId, reason });
}

export async function blockedPeople(db: Database, actor: string, orgId: string) {
  await requirePermission(db, actor, orgId, "read");
  return (
    await db
      .select({ id: blocks.blockedId })
      .from(blocks)
      .where(and(eq(blocks.orgId, orgId), eq(blocks.blockerId, actor)))
  ).map((r) => r.id);
}

export async function setPersonBlock(db: Database, actor: string, orgId: string, userId: string, blocked: boolean) {
  await requirePermission(db, actor, orgId, "read");
  if (userId === actor) throw new ValidationError("Cannot block yourself");
  if (blocked) {
    if (!(await getMembership(db, userId, orgId, { fresh: true }))) throw new NotFoundError("Member not found");
    await db.insert(blocks).values({ orgId, blockerId: actor, blockedId: userId }).onConflictDoNothing();
  } else
    await db
      .delete(blocks)
      .where(and(eq(blocks.orgId, orgId), eq(blocks.blockerId, actor), eq(blocks.blockedId, userId)));
}

// A report never grants the reviewer access to a private conversation.
async function moderationMessagePreview(db: Database, actor: string, orgId: string, id: string) {
  const m = await getMessageFor(db, orgId, id, actor);
  if (!m || m.deletedAt || isConfidential(m.meta)) return null;
  try {
    await requireChannelAccess(db, actor, orgId, m.channelId, { fresh: true });
    await requirePersonalCardRead(db, orgId, m, actor);
    return readableBody(m.body, m.meta).slice(0, 1000);
  } catch (e) {
    if (e instanceof ForbiddenError || e instanceof NotFoundError) return null;
    throw e;
  }
}

export async function moderationQueue(db: Database, actor: string, orgId: string) {
  await requirePermission(db, actor, orgId, "administrator");
  const pending = await db
    .select()
    .from(reports)
    .where(eq(reports.orgId, orgId))
    .orderBy(reports.createdAt, reports.id)
    .limit(100);
  const held = await db
    .select({ userId: suspended.userId, name: users.name })
    .from(suspended)
    .innerJoin(users, eq(users.id, suspended.userId))
    .where(eq(suspended.orgId, orgId));
  const ids = new Set(pending.flatMap((r) => (r.userId ? [r.reporterId, r.userId] : [r.reporterId])));
  const names = new Map(
    (
      await db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(inArray(users.id, [...ids]))
    ).map((u) => [u.id, u.name]),
  );
  const rows = [];
  const eligible = new Map<string, boolean>();
  for (const r of pending) {
    if (r.userId && !eligible.has(r.userId)) {
      const target = await getMembership(db, r.userId, orgId, { fresh: true });
      eligible.set(
        r.userId,
        !!target && target.role !== "owner" && !can(target, "administrator") && r.userId !== actor,
      );
    }
    const body = r.messageId ? await moderationMessagePreview(db, actor, orgId, r.messageId) : null;
    rows.push({
      id: r.id,
      canDelete: body !== null,
      canSuspend: !!r.userId && eligible.get(r.userId) === true,
      reason: r.reason,
      createdAt: r.createdAt.toISOString(),
      userId: r.userId,
      messageId: body === null ? null : r.messageId,
      body,
      reporterName: names.get(r.reporterId) ?? "—",
      targetName: r.userId ? (names.get(r.userId) ?? "—") : "—",
    });
  }
  return { reports: rows, suspended: held };
}

export async function resolveAbuse(
  deps: Deps,
  actor: string,
  orgId: string,
  id: string,
  action: "suspend" | "delete" | "dismiss",
) {
  const { db, pubsub } = deps;
  await requirePermission(db, actor, orgId, "administrator");
  const where = and(eq(reports.orgId, orgId), eq(reports.id, id));
  const [r] = await db.select().from(reports).where(where);
  if (!r) throw new NotFoundError("Report not found");
  if (action === "delete") {
    if (!r.messageId || (await moderationMessagePreview(db, actor, orgId, r.messageId)) === null)
      throw new ValidationError("Not a message report");
    await deleteMessage(deps, actor, orgId, r.messageId, async (tx) => {
      const [claimed] = await tx.delete(reports).where(where).returning({ id: reports.id });
      if (!claimed) throw new NotFoundError("Report not found");
    });
    return;
  }
  await db.transaction(async (tx) => {
    const [claimed] = await tx.delete(reports).where(where).returning({ id: reports.id });
    if (!claimed) throw new NotFoundError("Report not found");
    if (action === "suspend") {
      if (!r.userId || r.userId === actor) throw new ForbiddenError();
      await tx
        .select({ id: members.userId })
        .from(members)
        .where(and(eq(members.orgId, orgId), eq(members.userId, r.userId)))
        .for("update");
      const target = await getMembership(tx, r.userId, orgId, { includeBlocked: true });
      if (!target || target.role === "owner" || can(target, "administrator")) throw new ForbiddenError();
      await tx.insert(suspended).values({ orgId, userId: r.userId }).onConflictDoNothing();
    }
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actor },
      action: `moderation.${action}`,
      target: { type: "user", id: r.userId },
      details: { reportId: id },
    });
  });
  if (action === "suspend" && r.userId) {
    await announceMembers(pubsub, orgId);
    await publishOrgEvent(pubsub, { type: "membership.revoked", orgId, userId: r.userId });
  }
}

export async function restoreMemberAccess({ db, pubsub }: Deps, actor: string, orgId: string, userId: string) {
  await requirePermission(db, actor, orgId, "administrator");
  await db.transaction(async (tx) => {
    const [row] = await tx
      .delete(suspended)
      .where(and(eq(suspended.orgId, orgId), eq(suspended.userId, userId)))
      .returning({ id: suspended.userId });
    if (!row) throw new NotFoundError("Suspension not found");
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actor },
      action: "moderation.restore",
      target: { type: "user", id: userId },
    });
  });
  await announceMembers(pubsub, orgId);
}
