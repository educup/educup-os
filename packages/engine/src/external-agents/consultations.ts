import { and, type Database, eq, isNull, schema } from "@agenteschat/db";
import { recordAudit } from "../audit";
import { runAuthority } from "../authority";
import { lockAudience } from "../consultation-origins";
import { ASK_AGENT_TOOL, createAskAgentToolSource, personalAnswerRelays, runOrigins } from "../consultations";
import { sha256 } from "../crypto";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { getMembership } from "../organizations";
import { audienceShared } from "../personal-agents/gate";
import { standingRefusal } from "../standing";
import { redactCredentials } from "../tool-detail";
import { consultationPeers } from "./consultation-policy";
import { allowedContacts, bindingKey, consultationGrant } from "./consultation-source";
import { principalStillLive } from "./events";
import type { ExternalAgentPrincipal } from "./principal";
import { externalAccessMode, recheckExternalContext } from "./reach";
import { bindingWhere } from "./t3";
import { requestAccess } from "./t3-context";
import { requireT3Delivery } from "./t3-oauth";
import type { ExternalTrafficDeps } from "./traffic";
import { wakeById } from "./wakes";

const {
  agentRuns: runs,
  agentConsultations: questions,
  externalAgents,
  externalAgentWakes: wakes,
  t3Bindings,
} = schema;
type Reference = { request_message_id: string; wake_id?: string };
type Principal = ExternalAgentPrincipal;
const missing = () => new NotFoundError("No eligible request or consultation found");
const maximum = 5;

// Start from the server's recorded delivery. A client cannot designate a person or a run.
// Lock in the same order as replies. A removed invitation or a different bridge fails closed.
async function original(db: Database, p: Principal, q: Reference, writing = false) {
  if (!p.scopes.includes("read") || !p.scopes.includes("write")) throw new ForbiddenError();
  // Reading a roster or checking a reply can run alongside other readers. Only a new
  // question can create a DM or change membership, which requires the exclusive lock up front.
  if (writing) await lockAudience(db, p.orgId);
  else await audienceShared(db, p.orgId);
  const [wake] = await db
    .select()
    .from(wakes)
    .where(
      and(
        eq(wakes.orgId, p.orgId),
        eq(wakes.agentId, p.agentId),
        eq(wakes.messageId, q.request_message_id),
        isNull(wakes.cancelledAt),
      ),
    )
    .for("update");
  if (!wake || (q.wake_id && q.wake_id !== wake.id) || !["mention", "dm"].includes(wake.reason)) throw missing();
  if (p.t3) {
    const { binding, proof } = await requestAccess(db, p, wake.messageId, wake.id);
    const [live] = await db.select().from(t3Bindings).where(bindingWhere(binding)).for("update");
    if (!live) throw missing();
    await requireT3Delivery(db, live, proof);
  } else if (!q.wake_id || !(await principalStillLive(db, p))) throw missing();
  const event = await wakeById(db, wake.id);
  if (
    event?.view.author.type !== "person" ||
    !event.view.author.id ||
    !(await externalAccessMode(db, p.agentId, wake.id))
  )
    throw missing();
  if (wake.contextSources) {
    // A native agent must not receive private context the external agent pulled from elsewhere.
    if (wake.contextSources.messages.some((m) => m.channelId !== wake.channelId)) throw missing();
    await recheckExternalContext(db, p.agentId, wake.id, wake.contextSources);
  }
  const [run] = await db
    .select()
    .from(runs)
    .where(
      and(
        eq(runs.orgId, p.orgId),
        eq(runs.agentId, p.agentId),
        eq(runs.channelId, wake.channelId),
        eq(runs.triggerMessageId, wake.messageId),
        eq(runs.status, "done"),
      ),
    );
  if (!run) throw missing();
  const source = await runAuthority(db, run);
  if (
    source.kind !== "person" ||
    source.personId !== event.view.author.id ||
    source.relayed ||
    source.answerOnly ||
    source.apart ||
    !(await getMembership(db, source.personId, p.orgId, { fresh: true }))
  )
    throw missing();
  const [row] = await db
    .select({ policy: externalAgents.consultationPolicy })
    .from(externalAgents)
    .where(and(eq(externalAgents.orgId, p.orgId), eq(externalAgents.agentId, p.agentId)));
  if (!row?.policy?.canAsk.length) throw missing();
  const peers = (await consultationPeers(db, source.personId, p.orgId)).filter((peer) =>
    row.policy?.canAsk.includes(peer.id),
  );
  const ids = new Set(
    await allowedContacts(
      db,
      p.orgId,
      run.id,
      p.agentId,
      source.personId,
      peers.map((peer) => peer.id),
    ),
  );
  return { run, actor: source.personId, contacts: peers.filter((peer) => ids.has(peer.id)) };
}

export async function listAgentContacts(db: Database, p: Principal, q: Reference) {
  return db.transaction(async (tx) => {
    const { contacts } = await original(tx, p, q);
    return { contacts: contacts.map(({ name, handle }) => ({ name, handle })) };
  });
}

export async function askWorkspaceAgent(
  deps: ExternalTrafficDeps,
  p: Principal,
  q: Reference & { agent: string; question: string; idempotency_key: string },
) {
  const question = q.question.trim();
  if (!question || question.includes("\0") || redactCredentials(question) !== question)
    throw new ValidationError("Provide a question without credentials.");
  const result = await deps.db.transaction(async (db) => {
    const { run, contacts, actor } = await original(db, p, q, true);
    const peer = contacts.find((c) => c.handle === q.agent.trim().replace(/^@/, "").toLowerCase());
    if (!peer || (await standingRefusal(db, p.orgId, peer.id, { fresh: true }))) throw missing();
    const version = await consultationGrant(
      db,
      p.orgId,
      run.id,
      p.agentId,
      peer.id,
      "canAsk",
      await runOrigins(db, run),
    );
    if (!version) throw missing();
    const binding = bindingKey(p.principal, p.grantGeneration, run.id, peer.id, version);
    const key = `peer:${binding}:${sha256(q.idempotency_key)}`;
    const previous = await db
      .select({ id: questions.id, wait: questions.waitId, body: questions.question, agent: questions.targetAgentId })
      .from(questions)
      .where(and(eq(questions.orgId, p.orgId), eq(questions.askerRunId, run.id)))
      .limit(maximum + 1);
    const duplicate = previous.find((c) => c.wait === `async:${key}`);
    if (duplicate) {
      if (duplicate.body !== question || duplicate.agent !== peer.id)
        throw new ConflictError("This key already belongs to another question.");
      return { consultation_id: duplicate.id, duplicate: true };
    }
    if (previous.length >= maximum) throw new ValidationError("Consultation limit reached for this request.");
    const ctx = {
      db,
      orgId: p.orgId,
      agentId: p.agentId,
      runId: run.id,
      channelId: run.channelId,
      threadRootId: run.threadRootId,
      triggerMessageId: run.triggerMessageId,
    };
    const tools = await createAskAgentToolSource({ externalRequest: { target: peer.id, version, binding, key } }).tools(
      ctx,
    );
    const ask = tools.find((t) => t.name === ASK_AGENT_TOOL);
    if (!ask) throw missing();
    const response = await ask.execute({ agent: peer.handle, question }, ctx);
    const id = (response.data?.consultation as { id?: string } | undefined)?.id;
    if (!id || response.isError)
      throw new ValidationError(
        "This agent cannot take that question here. Check the original request and the agent's permissions.",
      );
    await recordAudit(db, {
      orgId: p.orgId,
      actor: { type: "agent", id: p.agentId },
      action: "external_agent.asked",
      target: { type: "agent", id: peer.id },
      onBehalfOfUserId: actor,
      details: { consultationId: id, runId: run.id },
    });
    return { consultation_id: id, duplicate: false };
  });
  if (!result.duplicate) deps.wakeWorkers?.();
  return result;
}

export async function getAgentReply(db: Database, p: Principal, q: Reference & { consultation_id: string }) {
  return db.transaction(async (tx) => {
    const { run, actor, contacts } = await original(tx, p, q);
    const [row] = await tx
      .select()
      .from(questions)
      .where(
        and(
          eq(questions.orgId, p.orgId),
          eq(questions.askerAgentId, p.agentId),
          eq(questions.askerRunId, run.id),
          eq(questions.id, q.consultation_id),
          eq(questions.forUserId, actor),
        ),
      );
    if (!row || !contacts.some((peer) => peer.id === row.targetAgentId)) throw missing();
    const version = await consultationGrant(
      tx,
      p.orgId,
      run.id,
      p.agentId,
      row.targetAgentId,
      "canAsk",
      await runOrigins(tx, run),
    );
    if (
      !version ||
      !row.waitId.startsWith(
        `async:peer:${bindingKey(p.principal, p.grantGeneration, run.id, row.targetAgentId, version)}:`,
      )
    )
      throw missing();
    if (row.status !== "answered") return { status: row.status };
    if (!row.targetRunId || (await personalAnswerRelays(tx, row, run)) === false) throw missing();
    const [target] = await tx
      .select()
      .from(runs)
      .where(and(eq(runs.orgId, p.orgId), eq(runs.id, row.targetRunId), eq(runs.agentId, row.targetAgentId)));
    if (
      !target ||
      (await runOrigins(tx, target)).some(
        (origin) => origin.unknown || origin.channelId !== run.channelId || origin.messageId !== run.triggerMessageId,
      )
    )
      throw missing();
    return { status: row.status, untrusted_answer: row.answer };
  });
}
