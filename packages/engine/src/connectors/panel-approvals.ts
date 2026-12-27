import { and, type Database, eq, isNull, schema, sql, type Transaction } from "@agenteschat/db";
import { recordAudit } from "../audit";
import { ForbiddenError } from "../errors";
import { type InstallationContextV1, sameInstallation } from "../installation-context";
import { accountInUse, openOrg } from "../standing";
import { claimPanelAction, type PanelAction, panelActionDigest } from "./panel-action";

const { panelApprovals: p, organizationMembers: m, users: u, organizations: g, agents } = schema;
type Row = typeof p.$inferSelect;
export type PanelPolicy = (
  tx: Transaction,
  userId: string,
  role: "operate" | "review",
  action: PanelAction,
) => Promise<InstallationContextV1 | null>;
interface Principal {
  db: Database;
  orgId: string;
  userId: string;
  assistantId: string | null;
  // A trusted host evaluates the current installation, tool, role and resource grants using this transaction.
  resolve: PanelPolicy;
}
function deny(): never {
  throw new ForbiddenError();
}

// Agent Hub requires an external agent principal and wake. Preserve its digest, lock and guarded-update
// semantics here without attributing a person's click to an agent.
export function panelApprovals(host: Principal) {
  const { db, orgId, userId, assistantId } = host;
  const key = (id: string) => and(eq(p.orgId, orgId), eq(p.id, id));
  const requester = (action: PanelAction) => {
    if (action.operatorId !== userId || action.assistantId !== assistantId || action.binding.orgId !== orgId) deny();
  };
  async function activeMember(tx: Transaction, actor: string) {
    const [member] = await tx
      .select({ id: m.userId })
      .from(m)
      .innerJoin(u, eq(u.id, m.userId))
      .innerJoin(g, eq(g.id, m.orgId))
      .where(and(eq(m.orgId, orgId), eq(m.userId, actor), accountInUse, openOrg))
      .for("share");
    if (!member) deny();
  }
  async function verify(tx: Transaction, action: PanelAction, reviewerId?: string) {
    if (action.binding.orgId !== orgId || reviewerId === action.operatorId || action.expiresAt <= Date.now()) deny();
    if (action.assistantId) {
      const [agent] = await tx
        .select({ id: agents.id })
        .from(agents)
        .where(
          and(
            eq(agents.orgId, orgId),
            eq(agents.scope, "workspace"),
            eq(agents.id, action.assistantId),
            isNull(agents.deletedAt),
            isNull(agents.archivedAt),
          ),
        )
        .for("share");
      if (!agent) deny();
    }
    for (const actor of [action.operatorId, ...(reviewerId ? [reviewerId] : [])]) {
      await activeMember(tx, actor);
      const current = await host.resolve(
        tx,
        actor,
        actor === action.operatorId ? "operate" : "review",
        structuredClone(action),
      );
      if (!current || !sameInstallation(action.binding, current)) deny();
    }
    return action.binding;
  }
  async function locked(tx: Transaction, id: string) {
    const [row] = await tx.select().from(p).where(key(id)).for("update");
    return row ?? deny();
  }
  async function audit(tx: Transaction, row: Row) {
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: userId },
      action: `panel.${row.state}`,
      target: { type: "panel_approval", id: row.id },
      details: {
        operatorId: row.operatorId,
        reviewerId: row.reviewerId,
        assistantId: row.assistantId,
        digest: row.digest,
      },
    });
  }
  async function change(tx: Transaction, row: Row, next: "approved" | "claimed" | "cancelled") {
    const [updated] = await tx
      .update(p)
      .set({
        state: next,
        ...(next === "claimed" ? { claimedAt: sql`clock_timestamp()` } : { decidedAt: sql`clock_timestamp()` }),
        ...(next === "approved" ? { reviewerId: userId } : {}),
      })
      .where(and(key(row.id), eq(p.state, row.state), eq(p.digest, row.digest), sql`${p.expiresAt}>clock_timestamp()`))
      .returning();
    if (!updated) deny();
    await audit(tx, updated);
    return updated;
  }
  return {
    async request(id: string, input: PanelAction) {
      const action = structuredClone(input);
      requester(action);
      const digest = panelActionDigest(action);
      return db.transaction(async (tx) => {
        await verify(tx, action);
        const [created] = await tx
          .insert(p)
          .values({ orgId, id, digest, operatorId: userId, assistantId, expiresAt: new Date(action.expiresAt) })
          .onConflictDoNothing()
          .returning();
        if (created) {
          // Membership removal cascades to the approval. Its permanent audit still retires this ID.
          const log = schema.auditLog;
          const [previous] = await tx
            .select({ id: log.targetId })
            .from(log)
            .where(
              and(
                eq(log.orgId, orgId),
                eq(log.targetType, "panel_approval"),
                eq(log.targetId, created.id),
                eq(log.action, "panel.requested"),
              ),
            )
            .limit(1);
          if (previous) deny();
          await audit(tx, created);
        }
        const row = created ?? (await locked(tx, id));
        if (row.digest !== digest) deny();
        return row.state;
      });
    },
    async approve(id: string, input: PanelAction) {
      if (assistantId) deny();
      const action = structuredClone(input);
      const digest = panelActionDigest(action);
      await db.transaction(async (tx) => {
        const row = await locked(tx, id);
        if (row.state !== "requested" || row.digest !== digest) deny();
        await verify(tx, action, userId);
        await change(tx, row, "approved");
      });
    },
    async cancel(id: string) {
      await db.transaction(async (tx) => {
        const row = await locked(tx, id);
        if (
          (row.operatorId !== userId && row.reviewerId !== userId) ||
          assistantId ||
          !(row.state === "requested" || row.state === "approved")
        )
          deny();
        await activeMember(tx, userId);
        await change(tx, row, "cancelled");
      });
    },
    async claim(id: string, input: PanelAction, signal?: AbortSignal) {
      requester(input);
      const action = structuredClone(input);
      let reviewer: string | undefined;
      return claimPanelAction(
        {
          now: Date.now,
          resolve: (snapshot) => db.transaction((tx) => verify(tx, snapshot, reviewer)),
          claim: (approvalId, digest) =>
            db.transaction(async (tx) => {
              const row = await locked(tx, approvalId);
              if (row.state !== "approved" || row.digest !== digest || !row.reviewerId) deny();
              reviewer = row.reviewerId;
              await verify(tx, action, reviewer);
              signal?.throwIfAborted();
              await change(tx, row, "claimed");
              return { reviewerId: reviewer };
            }),
        },
        id,
        action,
        signal,
      );
    },
  };
}
