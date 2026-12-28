import { and, desc, eq, gt, inArray, schema, sql } from "@agenteschat/db";
import { z } from "zod";
import { type PanelAction, panelActionDigest } from "../connectors/panel-action";
import { panelApprovals } from "../connectors/panel-approvals";
import { projectPanel } from "../connectors/panels";
import { sameInstallation } from "../installation-context";
import { canonicalJson, validateJson } from "../tools/json-schema";
import { checked, withPanel } from "./panel-catalog";
import { display, mappedPanelInput, panelMeta, resolvePanel, revalidate } from "./panel-runtime";
import {
  accountKey,
  authorizeCase,
  challenge,
  consume,
  hash,
  installation,
  missing,
  operations,
  parse,
  type SupportDeps,
  scoped,
  stale,
  type Target,
} from "./policy";

const p = schema.panelApprovals;
const request = z.strictObject({
  panelId: z.uuid(),
  revision: z.number().int().positive(),
  tool: z.string().min(1).max(128),
  proposal: z.string().max(128).optional(),
});
const choice = z.discriminatedUnion("step", [
  z.strictObject({ step: z.literal("request"), token: z.string().min(32).max(128) }),
  z.strictObject({ step: z.enum(["approve", "cancel", "execute"]), id: z.uuid() }),
]);
const reservation = z.strictObject({
  panelId: z.uuid(),
  tool: z.string(),
  assistantId: z.uuid().nullable(),
  digest: z.string(),
  expiresAt: z.number(),
});
function authority(deps: SupportDeps, s: Target, assistantId: string | null) {
  return panelApprovals({
    db: deps.db,
    orgId: s.orgId,
    userId: s.userId,
    assistantId,
    resolve: async (tx, userId, role, action) => {
      const ctx = await resolvePanel(
        tx,
        { ...s, userId },
        action.binding.installationId,
        action.tool,
        role === "review",
        action.assistantId,
      );
      if (ctx.tool.mode !== "review" || ctx.binding.audience !== action.destination) throw stale();
      return ctx.binding;
    },
  });
}

// Reconstruct the payload for every decision. The persisted receipt contains the digest,
// never the email address, private tool result or arguments supplied during review.
async function assemble(
  deps: SupportDeps,
  s: Target,
  panelId: string,
  tool: string,
  assistantId: string | null,
  expiresAt: number,
  signal?: AbortSignal,
) {
  const ctx = await resolvePanel(deps.db, s, panelId, tool, false, assistantId);
  if (ctx.tool.mode !== "review" || expiresAt <= Date.now() || !deps.callerIdentity?.get(new URL(ctx.c.serverUrl).host))
    throw missing();
  const args = await mappedPanelInput(deps, s, ctx, signal);
  const action: PanelAction = {
    binding: ctx.binding,
    operatorId: s.userId,
    assistantId,
    tool,
    destination: ctx.binding.audience,
    arguments: args,
    expiresAt,
  };
  return { ctx, action, digest: panelActionDigest(action) };
}
export async function reviewPanel(deps: SupportDeps, s: Target, raw: unknown, signal?: AbortSignal) {
  const value = parse(request, raw);
  let assistantId: string | null = null;
  if (value.proposal) {
    const proposal = parse(
      z.strictObject({ panelId: z.uuid(), tool: z.string(), assistantId: z.uuid(), resource: z.string() }),
      await consume(deps.db, s, "panel_proposal", value.proposal),
    );
    if (
      proposal.resource !== canonicalJson([s.connectionId, s.externalId, s.version]) ||
      proposal.panelId !== value.panelId ||
      proposal.tool !== value.tool
    )
      throw stale();
    assistantId = proposal.assistantId;
  }
  const expiresAt = Date.now() + 600_000;
  const { ctx, action, digest } = await assemble(deps, s, value.panelId, value.tool, assistantId, expiresAt, signal);
  if (ctx.row.revision !== value.revision) throw stale();
  await withPanel(deps, ctx.c, signal, async (_, catalog) => {
    const spec = checked(catalog, ctx.tool, ctx.o.resourceUri, ctx.o.spec[ctx.tool.name]);
    if (
      !ctx.o.spec[ctx.tool.name] ||
      validateJson(spec.inputSchema, action.arguments).length ||
      (assistantId && spec.ui !== undefined && !spec.ui?.model)
    )
      throw missing();
  });
  await revalidate(deps.db, s, ctx, assistantId);
  const token = await challenge(deps.db, s, "panel_review", {
    panelId: value.panelId,
    tool: value.tool,
    assistantId,
    digest,
    expiresAt,
  });
  return {
    token,
    panel: ctx.row.name,
    label: ctx.tool.label,
    tool: action.tool,
    destination: action.destination,
    arguments: action.arguments,
    assistantId,
    expiresAt,
  };
}
const match = (s: Target, id: string) =>
  and(
    scoped(operations, s),
    eq(operations.id, id),
    eq(operations.action, "panel"),
    eq(operations.externalId, s.externalId),
    eq(operations.observedVersion, s.version),
  );
async function pending(deps: SupportDeps, s: Target, id?: string) {
  await authorizeCase(deps.db, s, "panels");
  return deps.db
    .select({
      id: p.id,
      digest: p.digest,
      assistantId: p.assistantId,
      userId: p.operatorId,
      reviewerId: p.reviewerId,
      state: p.state,
      expiresAt: p.expiresAt,
      panelId: operations.providerId,
      tool: operations.senderId,
    })
    .from(operations)
    .innerJoin(p, and(eq(p.orgId, operations.orgId), eq(p.id, operations.id), eq(p.operatorId, operations.userId)))
    .where(
      and(
        scoped(operations, s),
        eq(operations.action, "panel"),
        eq(operations.externalId, s.externalId),
        eq(operations.observedVersion, s.version),
        id ? eq(p.id, id) : undefined,
        inArray(p.state, ["requested", "approved"]),
        gt(p.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(p.createdAt))
    .limit(30);
}
export async function panelActivity(deps: SupportDeps, s: Target) {
  const visible = [];
  for (const row of await pending(deps, s)) {
    if (!row.panelId) continue;
    const mine = row.userId === s.userId;
    if (!mine && row.reviewerId && row.reviewerId !== s.userId) continue;
    const ctx = await resolvePanel(deps.db, s, row.panelId, row.tool, !mine, row.assistantId).catch(() => null);
    if (!ctx) continue;
    visible.push({
      id: row.id,
      name: ctx.row.name,
      label: ctx.tool.label,
      userId: row.userId,
      assistantId: row.assistantId,
      expiresAt: row.expiresAt,
      tool: row.tool,
      state: row.state,
      mine,
      canCancel: mine || row.reviewerId === s.userId,
    });
  }
  return visible;
}
async function current(deps: SupportDeps, s: Target, id: string, signal?: AbortSignal) {
  const [row] = await pending(deps, s, id);
  if (!row?.panelId) throw missing();
  const mine = row.userId === s.userId;
  if (!mine && row.reviewerId && row.reviewerId !== s.userId) throw missing();
  const visible = await resolvePanel(deps.db, s, row.panelId, row.tool, !mine, row.assistantId);
  const request = await assemble(
    deps,
    { ...s, userId: row.userId },
    row.panelId,
    row.tool,
    row.assistantId,
    row.expiresAt.getTime(),
    signal,
  );
  if (request.digest !== row.digest || !sameInstallation(visible.binding, request.action.binding)) throw stale();
  await resolvePanel(deps.db, s, row.panelId, row.tool, !mine, row.assistantId);
  return { ...request, row, mine };
}
export async function inspectDecision(deps: SupportDeps, s: Target, id: string, signal?: AbortSignal) {
  const { action, mine, row, ctx } = await current(deps, s, id, signal);
  return {
    id,
    label: ctx.tool.label,
    tool: action.tool,
    destination: action.destination,
    arguments: action.arguments,
    assistantId: action.assistantId,
    operatorId: action.operatorId,
    expiresAt: action.expiresAt,
    mine,
    state: row.state,
  };
}
async function reserve(deps: SupportDeps, s: Target, token: string, signal?: AbortSignal) {
  const r = parse(reservation, await consume(deps.db, s, "panel_review", token));
  const { action, digest } = await assemble(deps, s, r.panelId, r.tool, r.assistantId, r.expiresAt, signal);
  if (digest !== r.digest) throw stale();
  // The same effect from a button and from the assistant shares one reservation. A
  // cancelled or expired proposal can be replaced. A lost acknowledgement cannot.
  const fingerprint = hash(
    canonicalJson([
      action.binding.connectionId,
      s.connectionId,
      s.externalId,
      s.version,
      action.tool,
      action.arguments,
    ]),
  );
  const id = crypto.randomUUID();
  await deps.db.transaction(async (tx) => {
    await installation(tx, s, true);
    await authorizeCase(tx, s, "panels");
    const [prior] = await tx
      .select({ id: operations.id })
      .from(operations)
      .where(
        and(
          scoped(operations, s),
          eq(operations.action, "panel"),
          eq(operations.fingerprint, fingerprint),
          sql`(${operations.state} in ('sending','done','uncertain') or
        (${operations.state}='review' and (${operations.createdAt}>now()-interval '30 seconds' or exists(
          select 1 from ${p} where ${p.orgId}=${operations.orgId} and ${p.id}=${operations.id}
          and (${p.state}='claimed' or (${p.state}<>'cancelled' and ${p.expiresAt}>now()))))))`,
        ),
      )
      .limit(1);
    if (prior) throw stale();
    await tx.insert(operations).values({
      ...accountKey(s),
      id,
      userId: s.userId,
      externalId: s.externalId,
      observedVersion: s.version,
      senderId: r.tool,
      action: "panel",
      state: "review",
      fingerprint,
      providerId: r.panelId,
    });
  });
  const state = await authority(deps, s, r.assistantId).request(id, action);
  return { id, state };
}
export async function decidePanel(deps: SupportDeps, s: Target, raw: unknown, signal?: AbortSignal) {
  const input = parse(choice, raw);
  if (input.step === "request") return reserve(deps, s, input.token, signal);
  const id = input.id;
  if (input.step === "cancel") {
    const [row] = await pending(deps, s, id);
    if (!row || (row.userId !== s.userId && row.reviewerId !== s.userId)) throw missing();
    await authority(deps, s, null).cancel(id);
    await deps.db.update(operations).set({ state: "cancelled", updatedAt: new Date() }).where(match(s, id));
    return { id, state: "cancelled" };
  }
  const { action, ctx, mine, row } = await current(deps, s, id, signal);
  if (input.step === "approve") {
    if (mine) throw missing();
    await authority(deps, s, null).approve(id, action);
    return { id, state: "approved" };
  }
  if (!mine || row.state !== "approved") throw missing();
  return withPanel(deps, ctx.c, signal, async (session, catalog) => {
    const spec = checked(catalog, ctx.tool, ctx.o.resourceUri, ctx.o.spec[ctx.tool.name]);
    if (
      !ctx.o.spec[ctx.tool.name] ||
      validateJson(spec.inputSchema, action.arguments).length ||
      (action.assistantId && spec.ui !== undefined && !spec.ui?.model)
    )
      throw stale();
    const claimed = await authority(deps, s, action.assistantId).claim(id, action, signal);
    const [row] = await deps.db
      .update(operations)
      .set({ state: "sending", updatedAt: new Date() })
      .where(and(match(s, id), eq(operations.state, "review")))
      .returning({ id: operations.id });
    if (!row) throw stale();
    let state = "uncertain";
    try {
      signal?.throwIfAborted();
      const result = await session.callTool(
        claimed.action.tool,
        claimed.action.arguments,
        panelMeta(deps, s, ctx, claimed.action.arguments, { ...claimed, id }),
      );
      state = result.isError ? "failed" : "done";
      await revalidate(deps.db, s, ctx, action.assistantId);
      return { id, state, ...(result.isError ? {} : { result: projectPanel(display(ctx), result) }) };
    } catch {
      return { id, state };
    } finally {
      await deps.db.update(operations).set({ state, updatedAt: new Date() }).where(match(s, id));
    }
  });
}
