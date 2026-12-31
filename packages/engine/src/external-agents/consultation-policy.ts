import { and, asc, type Database, eq, isNull, schema } from "@agenteschat/db";
import { ACCESS_COLUMNS, findsAgent, speakerOf } from "../audience";
import { recordAudit } from "../audit";
import { lockAudience } from "../consultation-origins";
import { ConflictError, ValidationError } from "../errors";
import { getMembership } from "../organizations";
import { managedExternalAgent, requireChange } from "./manage";

const { agents, externalAgents } = schema;
type Policy = NonNullable<typeof externalAgents.$inferSelect.consultationPolicy>;
type Selection = Pick<Policy, "canAsk" | "canBeAskedBy"> & { revision: string | null };

export async function consultationPeers(db: Database, actorId: string, orgId: string) {
  const speaker = speakerOf(await getMembership(db, actorId, orgId, { fresh: true }));
  const rows = await db
    .select({ ...ACCESS_COLUMNS, id: agents.id, name: agents.name, handle: agents.handle })
    .from(agents)
    .where(
      and(
        eq(agents.orgId, orgId),
        eq(agents.scope, "workspace"),
        eq(agents.external, false),
        isNull(agents.deletedAt),
        isNull(agents.archivedAt),
        isNull(agents.adminHoldAt),
        isNull(agents.operatorHoldAt),
      ),
    )
    .orderBy(asc(agents.name), asc(agents.handle));
  return rows.filter((a) => findsAgent(a, actorId, speaker)).map(({ id, name, handle }) => ({ id, name, handle }));
}

/** Only managers see this editor. Do not disclose peers that have become private to another person. */
export async function externalConsultationPolicy(db: Database, actorId: string, orgId: string, agentId: string) {
  const { row } = await managedExternalAgent(db, actorId, orgId, agentId);
  const peers = await consultationPeers(db, actorId, orgId);
  const policy = row.consultationPolicy;
  const visible = new Set(peers.map((p) => p.id));
  const canAsk = policy?.canAsk.filter((id) => visible.has(id)) ?? [];
  const canBeAskedBy = policy?.canBeAskedBy.filter((id) => visible.has(id)) ?? [];
  return {
    revision: policy?.revision ?? null,
    peers,
    canAsk,
    canBeAskedBy,
    unavailable:
      !!policy && (canAsk.length !== policy.canAsk.length || canBeAskedBy.length !== policy.canBeAskedBy.length),
  };
}

export async function setExternalConsultationPolicy(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
  input: Selection,
) {
  return db.transaction(async (tx) => {
    await lockAudience(tx, orgId);
    await requireChange(tx, actorId, orgId, agentId);
    await tx
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.orgId, orgId), eq(agents.id, agentId)))
      .for("update");
    const current = await externalConsultationPolicy(tx, actorId, orgId, agentId);
    if (input.revision !== current.revision)
      throw new ConflictError("These permissions changed. Reload them before saving.");
    const allowed = new Set(current.peers.map((p) => p.id));
    const selection = (list: string[]) => {
      if (list.length > 100 || list.some((id) => !allowed.has(id)))
        throw new ValidationError("Choose available workspace agents");
      return [...new Set(list)].sort();
    };
    const canAsk = selection(input.canAsk);
    const canBeAskedBy = selection(input.canBeAskedBy);
    if (
      current.revision !== null &&
      !current.unavailable &&
      canAsk.join() === current.canAsk.join() &&
      canBeAskedBy.join() === current.canBeAskedBy.join()
    )
      return current;
    const policy = { revision: Bun.randomUUIDv7(), enabledAt: new Date().toISOString(), canAsk, canBeAskedBy };
    await tx.update(externalAgents).set({ consultationPolicy: policy }).where(eq(externalAgents.agentId, agentId));
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "external_agent.consultations",
      target: { type: "agent", id: agentId },
      details: { revision: policy.revision, canAsk: canAsk.length, canBeAskedBy: canBeAskedBy.length },
    });
    return { ...current, revision: policy.revision, canAsk, canBeAskedBy, unavailable: false };
  });
}
