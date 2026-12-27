import { randomUUID } from "node:crypto";
import { and, type Database, desc, type Executor, eq, gt, inArray, isNull, schema } from "@agenteschat/db";
import { z } from "zod";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { validateJson } from "../tools/json-schema";
import {
  type Access,
  access,
  type Caller,
  checkRevision,
  credentials,
  event,
  jobs,
  need,
  nonce,
  receipts,
  records,
  scoped,
  scopeOf,
  sessionOnly,
  uuid,
} from "./access";
import { active } from "./activation";
import { operationEvent } from "./events";
import type { Operation } from "./manifest";
import type { DatabaseProvider, DataGrant } from "./providers";
import { fingerprint } from "./source";
import { subjectId } from "./subject";

type Row = typeof records.$inferSelect;
type Receipt = typeof receipts.$inferSelect;
const environment = "production";
type Fields = Record<string, unknown>;
const view = (r: Row) => ({
  id: r.id,
  ownerId: subjectId(r, r.ownerId),
  revision: r.revision,
  status: typeof r.fields.status === "string" ? r.fields.status : "pending",
  fields: Object.fromEntries(Object.entries(r.fields).filter(([key]) => key !== "status")),
});
export function effectiveOperations(a: Access, manifest: Fields): Operation[] {
  const operations = (manifest.operations as Operation[] | undefined) ?? [];
  if (!a.rights.has("run")) return [];
  return operations.filter((t) => t.enabled && a.rights.has(t.permission));
}

export async function toolsForApp(db: Database, actor: Caller, appId: string) {
  const a = await access(db, actor, appId);
  need(a, "run");
  if (!a.app.releaseId) return [];
  return effectiveOperations(a, (await active(db, a.app)).version.manifest);
}

function authorizeRecord(a: Access, row: Row, team: boolean) {
  if (team) {
    if (!row.teamId || !a.m.roleIds.includes(row.teamId))
      throw new ForbiddenError("Choose a record in one of your current teams");
  } else if (row.ownerId !== a.actor.userId) throw new NotFoundError();
}
function check(schema: Fields, value: unknown, field: string) {
  if (validateJson(schema, value, field).length)
    throw new ValidationError(`Check the declared ${field} schema`, "app_schema_mismatch");
}
function requestFields(input: Fields) {
  const s = JSON.stringify(input);
  if (!s || s.length > 32768 || /["](?:__proto__|constructor|prototype)["]\s*:/.test(s))
    throw new ValidationError("Check the operation arguments");
  return JSON.parse(s) as Fields;
}
async function queryRecords(db: Database, a: Access, t: Operation, args: Fields) {
  const team = t.permission === "team";
  const where = scoped(
    records,
    a.app,
    eq(records.environment, environment),
    eq(records.collection, t.collection),
    team ? inArray(records.teamId, a.m.roleIds) : eq(records.ownerId, a.actor.userId),
  );
  if (t.handler === "list") {
    const rows = await db
      .select()
      .from(records)
      .where(where)
      .orderBy(desc(records.updatedAt), desc(records.id))
      .limit(100);
    const output = { items: rows.map(view) };
    if (Buffer.byteLength(JSON.stringify(output)) > 256000)
      throw new ValidationError("Narrow this collection before listing");
    return output;
  }
  const [row] = await db
    .select()
    .from(records)
    .where(and(where, eq(records.id, uuid.parse(args.id))));
  if (!row) throw new NotFoundError();
  return view(row);
}
function teamFor(a: Access, fields: Fields) {
  if (fields.teamId === undefined || fields.teamId === null) return null;
  const teamId = uuid.parse(fields.teamId);
  if (!a.m.roleIds.includes(teamId)) throw new ForbiddenError("Select a team you belong to");
  return teamId;
}

async function changeRecord(db: Database, a: Access, t: Operation, args: Fields, apply: boolean) {
  const scope = scopeOf(a.app);
  const { userId } = a.actor;
  const collection = t.collection;
  if (t.handler === "create") {
    if (Object.hasOwn(args, "status") || Object.hasOwn(args, "ownerId")) throw new ForbiddenError();
    const teamId = teamFor(a, args);
    if (!apply) return;
    const [row] = await db
      .insert(records)
      .values({ ...scope, environment, collection, id: randomUUID(), ownerId: userId, teamId, fields: args })
      .returning();
    if (!row) throw new ConflictError("Could not add the record");
    return view(row);
  }
  const id = uuid.parse(args.id);
  const where = scoped(
    records,
    scope,
    eq(records.environment, environment),
    eq(records.collection, collection),
    eq(records.id, id),
  );
  const [row] = await db.select().from(records).where(where).for("update");
  if (!row) throw new NotFoundError();
  authorizeRecord(a, row, t.handler === "decide");
  if (row.revision !== args.revision) throw new ConflictError("The record changed", "version_conflict");
  if (row.fields.status && row.fields.status !== "pending") throw new ConflictError("This record is already decided");
  if (t.handler === "delete") {
    if (!apply) return;
    await db.delete(records).where(where);
    return { id };
  }
  let fields: Fields;
  if (t.handler === "decide") {
    if (row.ownerId === userId) throw new ForbiddenError("A different team member must decide");
    fields = { ...row.fields, status: z.enum(["approved", "rejected"]).parse(args.decision) };
  } else if (t.handler === "update") {
    fields = z.record(z.string(), z.unknown()).parse(args.fields);
    if (Object.hasOwn(fields, "status") || Object.hasOwn(fields, "ownerId")) throw new ForbiddenError();
  } else throw new ValidationError("Invalid handler");
  const teamId = t.handler === "decide" ? row.teamId : teamFor(a, fields);
  if (!apply) return;
  const [updated] = await db
    .update(records)
    .set({ fields, teamId, revision: row.revision + 1, updatedAt: new Date() })
    .where(where)
    .returning();
  if (!updated) throw new NotFoundError();
  return view(updated);
}

const binding = (a: Access, t: Operation, args: Fields, key: string) =>
  fingerprint({
    ...scopeOf(a.app),
    releaseId: a.app.releaseId,
    actor: a.actor.userId,
    client: a.actor.principal?.id ?? "session",
    tool: t,
    key,
    args,
  });
const receiptView = (row: Receipt) => ({
  receiptId: row.id,
  status: row.status,
  operation: row.operation,
  expiresAt: row.expiresAt.toISOString(),
  ...(row.status === "done" ? { result: row.result } : {}),
});

// The server mediates every managed operation. An unavailable database must never
// redirect a write to an installation's local records table.
async function managedOperation(
  tx: Database,
  a: Access,
  t: Operation,
  args: Fields,
  provider: DatabaseProvider | undefined,
  phase: DataGrant["phase"],
  receipt?: string,
) {
  const [record] = await tx
    .select({ project: jobs.providerId })
    .from(jobs)
    .where(scoped(jobs, a.app, eq(jobs.kind, "provision_backend"), eq(jobs.state, "ready")))
    .orderBy(desc(jobs.updatedAt))
    .limit(1);
  if (!provider?.operation || !record?.project || !a.app.releaseId)
    throw new ConflictError("Managed database unavailable", "app_provider_unconfigured");
  const scope = scopeOf(a.app);
  const grant: DataGrant = {
    collection: t.collection,
    teams: a.m.roleIds,
    permission: t.permission,
    handler: t.handler,
    phase,
    receipt,
  };
  const value = await provider.operation(scope, {
    projectId: record.project,
    subject: subjectId(scope, a.actor.userId),
    releaseId: a.app.releaseId,
    grant,
    payload: args,
  });
  if (Buffer.byteLength(JSON.stringify(value)) > 256000)
    throw new ValidationError("Narrow this collection before listing");
  return value;
}
export async function invokeOperation(
  db: Database,
  actor: Caller,
  appId: string,
  operation: string,
  input: Fields,
  key?: string,
  provider?: DatabaseProvider,
) {
  const args = requestFields(input);
  return db.transaction(async (tx) => {
    const a = await access(tx, actor, appId, true);
    need(a, "run");
    const { release, version } = await active(tx, a.app);
    const t = effectiveOperations(a, version.manifest).find((item) => item.id === operation);
    if (!t) throw new ForbiddenError();
    check(t.inputSchema, args, "input");
    if (t.handler === "list" || t.handler === "get") {
      const result =
        a.app.backend === "managed"
          ? await managedOperation(tx, a, t, args, provider, "read")
          : await queryRecords(tx, a, t, args);
      check(t.outputSchema, result, "output");
      await event(tx, actor, appId, "tool_read", { releaseId: release.id, outcome: t.id });
      return { status: "done", operation, result };
    }
    if (t.approval !== "required") throw new ForbiddenError();
    const requestKey = nonce.parse(key);
    const clientId = actor.principal?.id ?? "session";
    const hash = binding(a, t, args, requestKey);
    const [old] = await tx
      .select()
      .from(receipts)
      .where(
        scoped(
          receipts,
          a.app,
          eq(receipts.actorId, actor.userId),
          eq(receipts.clientId, clientId),
          eq(receipts.requestKey, requestKey),
        ),
      );
    if (old) {
      if (old.fingerprint !== hash) throw new ConflictError("Request key already used", "key_conflict");
      return receiptView(old);
    }
    const id = randomUUID();
    if (a.app.backend === "managed") {
      const simulated = await managedOperation(tx, a, t, args, provider, "check", id);
      check(t.outputSchema, simulated, "output");
    } else await changeRecord(tx, a, t, args, false);
    const [row] = await tx
      .insert(receipts)
      .values({
        id,
        ...scopeOf(a.app),
        actorId: actor.userId,
        clientId,
        requestKey,
        fingerprint: hash,
        releaseId: release.id,
        status: "approval",
        operation,
        args,
        expiresAt: new Date(Date.now() + 15 * 60_000),
      })
      .returning();
    if (!row) throw new ConflictError("Approval not recorded");
    await event(tx, actor, appId, "tool_requested", { releaseId: release.id, receiptId: row.id, outcome: t.id });
    return receiptView(row);
  });
}

/** The named owner sees and confirms the exact arguments. A service, access token or embedded
 * app can request a write but cannot give the human decision. Check the credential again on commit. */
async function liveBusiness(tx: Executor, a: Access, row: Receipt, t: Operation) {
  if (row.clientId === "session") return;
  const [named] = await tx
    .select()
    .from(credentials)
    .where(
      scoped(
        credentials,
        a.app,
        eq(credentials.id, row.clientId),
        eq(credentials.ownerId, row.actorId),
        isNull(credentials.revokedAt),
        gt(credentials.expiresAt, new Date()),
      ),
    );
  if (named) {
    if (
      !["personal", "service", "session"].includes(named.kind) ||
      !named.rights.includes(t.permission) ||
      !named.rights.includes("run")
    )
      throw new ForbiddenError();
    if (named.kind === "service") need(a, "tokens");
    return;
  }
  const { appTokens: tokens, appGrants: g } = schema;
  const family = await tx
    .select({ resource: g.resource, allowed: g.scopes, scopes: tokens.scopes })
    .from(tokens)
    .innerJoin(g, eq(g.id, tokens.grantId))
    .where(
      and(
        eq(g.orgId, row.orgId),
        eq(g.userId, row.actorId),
        eq(tokens.familyId, row.clientId),
        isNull(tokens.revokedAt),
        isNull(g.revokedAt),
        gt(tokens.expiresAt, new Date()),
      ),
    );
  if (
    !family.some(
      (f) =>
        f.resource.endsWith("/mcp/apps/" + row.appId) && f.allowed.includes("write") && f.scopes?.includes("write"),
    )
  )
    throw new ForbiddenError();
}
export async function operationReceipts(db: Database, actor: Caller, appId: string, offset = 0) {
  sessionOnly(actor);
  const a = await access(db, actor, appId);
  need(a, "run");
  if (!a.app.releaseId) return [];
  const live = new Set(effectiveOperations(a, (await active(db, a.app)).version.manifest).map((o) => o.id));
  const rows = await db
    .select()
    .from(receipts)
    .where(scoped(receipts, a.app, eq(receipts.actorId, actor.userId), eq(receipts.releaseId, a.app.releaseId)))
    .orderBy(desc(receipts.createdAt))
    .offset(offset)
    .limit(50);
  return rows
    .filter((r) => live.has(r.operation))
    .map((r) => ({
      ...receiptView(r),
      approval: r.fingerprint,
      args: r.args,
      clientId: r.clientId,
      releaseId: r.releaseId,
      expired: r.expiresAt.getTime() <= Date.now(),
    }));
}

export async function decideOperation(
  db: Database,
  actor: Caller,
  appId: string,
  id: string,
  approval: string,
  approve: boolean,
  provider?: DatabaseProvider,
) {
  sessionOnly(actor);
  return db.transaction(async (tx) => {
    const a = await access(tx, actor, appId, true);
    need(a, "run");
    const where = scoped(receipts, a.app, eq(receipts.id, id), eq(receipts.actorId, actor.userId));
    const [row] = await tx.select().from(receipts).where(where).for("update");
    if (!row) throw new NotFoundError();
    checkRevision(row.fingerprint, approval);
    checkRevision(row.releaseId, a.app.releaseId);
    const { version } = await active(tx, a.app);
    const t = effectiveOperations(a, version.manifest).find((item) => item.id === row.operation);
    if (t?.approval !== "required") throw new ForbiddenError();
    if (row.status !== "approval") return receiptView(row);
    const expired = row.expiresAt.getTime() <= Date.now();
    const accept = approve && !expired;
    let result: Fields = {};
    if (accept) {
      await liveBusiness(tx, a, row, t);
      const exact = fingerprint({
        ...scopeOf(a.app),
        releaseId: a.app.releaseId,
        actor: row.actorId,
        client: row.clientId,
        tool: t,
        key: row.requestKey,
        args: row.args,
      });
      checkRevision(row.fingerprint, exact);
      check(t.inputSchema, row.args, "input");
      const value =
        a.app.backend === "managed"
          ? await managedOperation(tx, a, t, row.args, provider, "commit", row.id)
          : await changeRecord(tx, a, t, row.args, true);
      if (!value) throw new ValidationError("No result");
      check(t.outputSchema, value, "output");
      result = value;
    }
    const status = expired ? "expired" : accept ? "done" : "rejected";
    const [saved] = await tx
      .update(receipts)
      .set({ result, status, approvedBy: accept ? actor.userId : null, completedAt: new Date() })
      .where(where)
      .returning();
    if (!saved) throw new ConflictError("Could not record the decision");
    if (status === "done" && row.releaseId) await operationEvent(tx, a.app, row.releaseId, id, row.operation);
    await event(tx, actor, appId, "tool_decision", {
      releaseId: row.releaseId ?? undefined,
      receiptId: id,
      outcome: status,
    });
    return receiptView(saved);
  });
}
