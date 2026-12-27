import { randomBytes, randomUUID } from "node:crypto";
import { and, asc, type Database, desc, type Executor, eq, inArray, lte, schema } from "@agenteschat/db";
import { z } from "zod";
import { openSecret, type SealedSecret, sealSecret } from "../crypto";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { signWebhook } from "../integrations/webhook";
import { assertPublicHttpsUrl, dispatchCallback, publicHttpsFetch, type ResolveHost } from "../net-guard";
import {
  access,
  administer,
  apps,
  type Caller,
  checkRevision,
  event,
  need,
  releases,
  type Scope,
  scoped,
  scopeOf,
  sessionOnly,
  uuid,
  version,
  versions,
} from "./access";
import { checkProvider, type Providers } from "./providers";

const { studioHooks: hooks, studioDeliveries: deliveries } = schema;
type Hook = typeof hooks.$inferSelect;
type Delivery = typeof deliveries.$inferSelect;
const topics = z.enum(["release.activated", "operation.committed", "schedule.elapsed"]);
type Topic = z.infer<typeof topics>;
const entry = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_]{0,47}$/),
    everyMinutes: z.number().int().min(5).max(10080),
    offsetMinutes: z.number().int().nonnegative().max(10079).default(0),
  })
  .strict()
  .refine((row) => row.offsetMinutes < row.everyMinutes);
export const schedules = z
  .array(entry)
  .max(12)
  .refine((items) => new Set(items.map((row) => row.id)).size === items.length);
type Timer = z.infer<typeof entry>;
const idOf = (s: Scope, id: string) => ["studio-hook", s.orgId, s.appId, id].join("/");
const hookData = z.object({ url: z.string(), secret: z.string() }).strict();
const target = z.object({ url: z.string().trim().min(1).max(1024), events: z.array(topics).min(1).max(3) }).strict();
export const hookChange = z.object({ appId: uuid, expected: uuid.nullable(), target: target.nullable() }).strict();
export const deliveryPage = z.object({ appId: uuid, offset: version.default(0) }).strict();
const view = (h?: Hook) =>
  h
    ? {
        id: h.id,
        origin: h.origin,
        events: h.events,
        changedAt: h.updatedAt.toISOString(),
        nextTick: h.nextTick?.toISOString() ?? null,
      }
    : null;
const minute = 60000;
function windowOf(timer: Timer, now: number) {
  const width = timer.everyMinutes * minute,
    offset = timer.offsetMinutes * minute;
  return Math.floor((now - offset) / width) * width + offset;
}
function dueAfter(timers: Timer[], now: number) {
  if (!timers.length) return null;
  return new Date(Math.min(...timers.map((timer) => windowOf(timer, now) + timer.everyMinutes * minute)));
}
async function currentTimers(tx: Executor, s: Scope, releaseId: string | null) {
  if (!releaseId) return [];
  const [result] = await tx
    .select({ manifest: versions.manifest })
    .from(releases)
    .innerJoin(versions, scoped(versions, s, eq(versions.sha, releases.sha)))
    .where(scoped(releases, s, eq(releases.id, releaseId)));
  return schedules.parse(result?.manifest.schedules ?? []);
}
async function hookOwner(db: Database, actor: Caller, appId: string, write = false) {
  sessionOnly(actor);
  const a = await access(db, actor, appId, write);
  need(a, "configure");
  if (!administer(a.m)) throw new ForbiddenError();
  return a;
}
async function hookRow(db: Executor, s: Scope) {
  const [hook] = await db.select().from(hooks).where(scoped(hooks, s));
  return hook;
}
export async function hookSettings(db: Database, actor: Caller, input: z.infer<typeof deliveryPage>) {
  const { appId, offset } = deliveryPage.parse(input);
  const { app } = await hookOwner(db, actor, appId);
  const rows = await db
    .select()
    .from(deliveries)
    .where(scoped(deliveries, app))
    .orderBy(desc(deliveries.createdAt), desc(deliveries.id))
    .limit(26)
    .offset(offset);
  return {
    hook: view(await hookRow(db, app)),
    items: rows.slice(0, 25).map((r) => ({
      id: r.id,
      releaseId: r.releaseId,
      event: r.kind,
      status: r.status,
      state: r.state,
      attempts: r.attempts,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      retryAt: r.state === "queued" ? r.due.toISOString() : null,
    })),
    next: rows.length > 25 ? offset + 25 : null,
  };
}
export async function configureHook(
  db: Database,
  actor: Caller,
  profiles: Providers,
  input: z.infer<typeof hookChange>,
  resolve?: ResolveHost,
) {
  const { appId, expected, target } = hookChange.parse(input);
  await hookOwner(db, actor, appId);
  const url = target ? await assertPublicHttpsUrl(target.url, resolve, { publicOnly: true }) : null;
  if (url && (url.hash || url.port || url.origin === new URL(profiles.publicUrl).origin))
    throw new ValidationError("Use an external HTTPS callback on its standard port");
  return db.transaction(async (tx) => {
    const { app } = await hookOwner(tx, actor, appId, true);
    const s = scopeOf(app);
    const old = await hookRow(tx, s);
    checkRevision(old?.id ?? null, expected);
    if (old) {
      await tx.delete(hooks).where(scoped(hooks, s));
      await tx
        .update(deliveries)
        .set({ state: "cancelled", lease: null, updatedAt: new Date() })
        .where(scoped(deliveries, s, eq(deliveries.hookId, old.id), inArray(deliveries.state, ["queued", "working"])));
    }
    if (!url || !target) {
      await event(tx, actor, appId, "webhook_disabled");
      return { hook: null };
    }
    const id = randomUUID(),
      secret = "whsec_" + randomBytes(32).toString("base64");
    const key = checkProvider(profiles.keyWrappers?.[0], "key_wrapper");
    const encrypted = JSON.stringify(await sealSecret(key, JSON.stringify({ url: url.href, secret }), idOf(app, id)));
    const events = [...new Set(target.events)];
    const nextTick = events.includes("schedule.elapsed")
      ? dueAfter(await currentTimers(tx, s, app.releaseId), Date.now())
      : null;
    const [row] = await tx
      .insert(hooks)
      .values({ ...s, id, actorId: actor.userId, events, nextTick, origin: url.origin, encrypted })
      .returning();
    await event(tx, actor, appId, "webhook_changed", { keyId: id, count: events.length });
    return { hook: view(row), secret };
  });
}
async function enqueue(
  tx: Executor,
  hook: Hook,
  releaseId: string,
  kind: Topic,
  key: string,
  payload: Record<string, unknown>,
  now: Date,
) {
  if (!hook.events.includes(kind)) return;
  await tx
    .insert(deliveries)
    .values({
      ...scopeOf(hook),
      hookId: hook.id,
      id: randomUUID(),
      releaseId,
      kind,
      eventKey: kind + "/" + key,
      payload,
      state: "queued",
      createdAt: now,
      updatedAt: now,
      due: now,
    })
    .onConflictDoNothing({ target: [deliveries.orgId, deliveries.appId, deliveries.eventKey] });
}
export async function releaseEvents(tx: Executor, s: Scope, releaseId: string, revision: string) {
  const hook = await hookRow(tx, s);
  if (!hook) return;
  const now = new Date();
  await enqueue(tx, hook, releaseId, "release.activated", releaseId, { revision }, now);
  const nextTick = hook.events.includes("schedule.elapsed")
    ? dueAfter(await currentTimers(tx, s, releaseId), +now)
    : null;
  await tx
    .update(hooks)
    .set({ nextTick })
    .where(scoped(hooks, s, eq(hooks.id, hook.id)));
}
export async function operationEvent(tx: Executor, s: Scope, releaseId: string, receiptId: string, operation: string) {
  const hook = await hookRow(tx, s);
  if (hook) await enqueue(tx, hook, releaseId, "operation.committed", receiptId, { operation, receiptId }, new Date());
}
/** A missed interval collapses to the latest slot. Resume never replays the entire outage. */
export async function tickSchedule(db: Database, now = new Date()) {
  return db.transaction(async (tx) => {
    const [hook] = await tx
      .select()
      .from(hooks)
      .where(lte(hooks.nextTick, now))
      .orderBy(asc(hooks.nextTick))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!hook?.nextTick) return false;
    const [app] = await tx
      .select({ releaseId: apps.releaseId, archived: apps.archivedAt })
      .from(apps)
      .where(scoped(apps, hook));
    const releaseId = app?.archived ? null : (app?.releaseId ?? null);
    const timers = releaseId ? await currentTimers(tx, hook, releaseId) : [];
    if (releaseId)
      for (const timer of timers) {
        const slot = windowOf(timer, +now);
        if (slot < +hook.nextTick) continue;
        await enqueue(
          tx,
          hook,
          releaseId,
          "schedule.elapsed",
          timer.id + "/" + slot,
          { schedule: timer.id, scheduledAt: new Date(slot).toISOString() },
          now,
        );
      }
    await tx
      .update(hooks)
      .set({ nextTick: dueAfter(timers, +now) })
      .where(scoped(hooks, hook));
    return true;
  });
}
const network = publicHttpsFetch({ publicOnly: true });
const delays = [5000, 30000, 120000, 600000];
async function takeDelivery(db: Database, now: Date) {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(deliveries)
      .where(and(inArray(deliveries.state, ["queued", "working"]), lte(deliveries.due, now)))
      .orderBy(asc(deliveries.due), asc(deliveries.id))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!row) return;
    const [claimed] = await tx
      .update(deliveries)
      .set({
        state: "working",
        lease: randomUUID(),
        attempts: row.attempts + 1,
        due: new Date(+now + 60000),
        updatedAt: now,
      })
      .where(scoped(deliveries, row, eq(deliveries.id, row.id)))
      .returning();
    return claimed;
  });
}
const claimed = (d: Delivery) =>
  scoped(deliveries, d, eq(deliveries.id, d.id), eq(deliveries.state, "working"), eq(deliveries.lease, d.lease ?? ""));
async function current(db: Database, d: Delivery, write = false) {
  const hook = await hookRow(db, d);
  if (!hook || hook.id !== d.hookId || !hook.events.includes(d.kind)) throw new ForbiddenError();
  const { app } = await hookOwner(db, { orgId: d.orgId, userId: hook.actorId }, d.appId, write);
  if (!app.releaseId || app.releaseId !== d.releaseId) throw new ForbiddenError();
  if (write) {
    const [live] = await db.select({ id: deliveries.id }).from(deliveries).where(claimed(d)).for("update");
    if (!live || (await hookRow(db, d))?.id !== hook.id) throw new ForbiddenError();
  }
  return hook;
}
export async function deliverStudioEvent(
  db: Database,
  resolve: (orgId: string) => Providers,
  now = new Date(),
  send: typeof fetch = network,
) {
  const d = await takeDelivery(db, now);
  if (!d) return false;
  let status: number | null = null;
  let state: Delivery["state"] = "failed";
  try {
    if (d.attempts > delays.length + 1) throw new ConflictError("Too many attempts");
    const hook = await current(db, d);
    const wrappers = checkProvider(resolve(d.orgId).keyWrappers, "key_wrapper");
    const { url, secret } = hookData.parse(
      JSON.parse(await openSecret(wrappers, JSON.parse(hook.encrypted) as SealedSecret, idOf(d, hook.id))),
    );
    if (new URL(url).origin !== hook.origin) throw new ForbiddenError();
    const body = JSON.stringify({
      version: 1,
      id: d.id,
      type: d.kind,
      appId: d.appId,
      orgId: d.orgId,
      releaseId: d.releaseId,
      createdAt: d.createdAt.toISOString(),
      data: d.payload,
    });
    const response = await dispatchCallback(
      send,
      url,
      {
        method: "POST",
        body,
        headers: { "content-type": "application/json", ...signWebhook(secret, d.id, body, +now) },
        signal: AbortSignal.timeout(8000),
        redirect: "error",
      },
      async (start) => {
        await db.transaction(async (tx) => {
          await current(tx, d, true);
          start();
        });
      },
    );
    status = response.status;
    await response.body?.cancel().catch(() => {});
    state = response.ok ? "sent" : status === 408 || status === 429 || status >= 500 ? "queued" : "failed";
  } catch (error) {
    state = error instanceof ForbiddenError || error instanceof NotFoundError ? "cancelled" : "queued";
  }
  const delay = delays[d.attempts - 1];
  if (state === "queued" && !delay) state = "failed";
  await db
    .update(deliveries)
    .set({ state, lease: null, updatedAt: now, status, due: new Date(+now + (delay ?? 0)) })
    .where(claimed(d));
  return true;
}
