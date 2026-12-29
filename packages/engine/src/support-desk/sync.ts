import { createHmac, timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, lte, or, schema, sql } from "@agenteschat/db";
import { z } from "zod";
import { openOrg } from "../standing";
import { draftBudget } from "./drafts";
import {
  type Actor,
  accountKey,
  accounts,
  cases,
  challenges,
  type Installation,
  id,
  installation,
  installs,
  links,
  missing,
  operations,
  parse,
  readCredential,
  receipts,
  records,
  region,
  requireDeskManager,
  type SupportDeps,
  scoped,
  settingsSchema,
  stale,
  work,
} from "./policy";
import { committed, type Effects, project, tombstone, verifyJob } from "./projection";
import { type Api, epoch, intercom, keyOf, list, object, ProviderError, targetId } from "./provider";
import { scheduleChecks } from "./reconcile";

const seconds = (n: Date) => Math.floor(n.getTime() / 1000);
const nonce = z.string().min(1).max(240);
const event = z.object({
  id: nonce,
  app_id: id,
  topic: z.string().max(150),
  created_at: z.number().int().positive(),
  data: z.object({ item: z.record(z.string(), z.unknown()) }),
});
const key = (entry: Installation, eventId: string) => and(scoped(receipts, entry), eq(receipts.eventId, eventId));
const at = (ms: number) => new Date(Date.now() + ms);

/** Verify the exact bytes before decoding. Durable receipts contain no customer message.
 * The worker refetches the canonical object and ignores delivery order. */
export async function acceptIntercom(deps: SupportDeps, connectionId: string, signature: string, raw: Uint8Array) {
  if (!z.uuid().safeParse(connectionId).success || raw.length > 2_097_152 || !/^sha1=[a-f0-9]{40}$/i.test(signature))
    throw missing();
  const rows = await deps.db
    .select({ entry: installs })
    .from(installs)
    .innerJoin(accounts, and(eq(accounts.orgId, installs.orgId), eq(accounts.connectionId, installs.connectionId)))
    .where(and(eq(installs.connectionId, connectionId), eq(accounts.enabled, true)))
    .limit(2);
  if (rows.length !== 1 || !rows[0]) throw missing();
  const { entry } = rows[0];
  const hook = await readCredential(deps, entry, "hook");
  const expected = createHmac("sha1", hook.token).update(raw).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature.slice(5), "hex"))) throw missing();
  let incoming: unknown;
  try {
    incoming = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    throw missing();
  }
  const msg = parse(event, incoming);
  if (msg.app_id !== entry.appId || !epoch(msg.created_at) || msg.created_at > seconds(new Date()) + 300)
    throw missing();
  const [subject = ""] = msg.topic.split(".");
  const policy = parse(settingsSchema, entry.settings);
  if (
    !["conversation", "contact", "ticket"].includes(subject) ||
    (subject === "ticket" && !policy.includeTickets) ||
    (subject === "contact" && !policy.includeContacts)
  )
    return { accepted: false };
  const obj = msg.data.item;
  const source = object(obj[subject]);
  const externalId = targetId(source.id ?? obj.id);
  const stamped = new Date(msg.created_at * 1000);
  if (
    stamped < new Date((entry.startedAt?.getTime() ?? Date.now()) - 60000) ||
    stamped < at(-entry.retentionDays * 86_400_000)
  )
    return { accepted: false };
  const queued = await deps.db.transaction(async (tx) => {
    await verifyJob(tx, { ...entry, lease: null });
    const pending = await tx
      .insert(receipts)
      .values({ ...accountKey(entry), eventId: msg.id, subject, externalId, topic: msg.topic, emittedAt: stamped })
      .onConflictDoNothing()
      .returning();
    if (!pending.length) return false;
    // Do not defeat provider backoff, even when many webhooks arrive together.
    if (!entry.failures)
      await tx
        .update(installs)
        .set({ nextAttempt: new Date() })
        .where(and(scoped(installs, entry), eq(installs.failures, 0)));
    return true;
  });
  return { accepted: true, queued };
}

const cursor = z.object({ kind: z.enum(["conversation", "ticket"]), after: z.string().max(4096).optional() });
async function page(api: Api, entry: Installation, position: string | null) {
  const { kind, after } = position
    ? parse(cursor, JSON.parse(position))
    : { kind: "conversation" as const, after: undefined };
  const from = entry.watermark ?? entry.startedAt;
  if (!from) throw stale();
  const until = entry.windowEnd ?? new Date();
  const policy = parse(settingsSchema, entry.settings);
  const lower = Math.max(seconds(from) - (entry.watermark ? 90 : 1), seconds(at(-entry.retentionDays * 86400000)));
  const root = kind + "s";
  const raw = object(
    await api("/" + root + "/search", {
      body: {
        query: {
          operator: "AND",
          value: [
            { field: "updated_at", operator: ">", value: lower },
            { field: "updated_at", operator: "<", value: seconds(until) + 1 },
          ],
        },
        pagination: { per_page: 50, ...(after ? { starting_after: after } : {}) },
      },
    }),
  );
  if (!Array.isArray(raw[root])) throw new ProviderError(502);
  const items = list(raw[root]);
  const pages = object(raw.pages);
  const next = object(pages.next).starting_after;
  if ((pages.next && !next) || (next && next === after) || items.length > 50) throw new ProviderError(502);
  const following = next
    ? JSON.stringify(parse(cursor, { kind, after: next }))
    : kind === "conversation" && policy.includeTickets
      ? JSON.stringify({ kind: "ticket" })
      : null;
  return { items, kind, following, until };
}
const errorCode = (e: unknown) => (e instanceof ProviderError ? e.code : "sync_failed");
function backoff(attempt: number, err: unknown) {
  return Math.max(err instanceof ProviderError ? err.after : 0, Math.min(900000, 2000 * 2 ** Math.min(attempt, 9)));
}
async function ingest(
  deps: SupportDeps,
  entry: Installation,
  api: Api,
  receipt: typeof receipts.$inferSelect,
  effects: Effects,
) {
  const { externalId, eventId } = receipt;
  const kind = parse(z.enum(["ticket", "conversation", "contact"]), receipt.subject);
  const [check] =
    kind === "conversation" && receipt.topic === "inspect"
      ? await deps.db
          .select({ page: records.searchPage })
          .from(records)
          .where(and(scoped(records, entry), eq(records.kind, kind), eq(records.externalId, externalId)))
      : [];
  const pointPage = check?.page || 1;
  let result: unknown;
  try {
    const path = `/${kind}s/${targetId(externalId)}${kind === "conversation" ? `?display_as=plaintext&page=${pointPage}&per_page=100` : ""}`;
    result = await api(path);
    if (keyOf(object(result).id) !== externalId) throw new ProviderError(502);
  } catch (err) {
    if (!(err instanceof ProviderError && err.status === 404)) throw err;
  }
  return deps.db.transaction(async (tx) => {
    await verifyJob(tx, entry);
    const [waiting] = await tx
      .select()
      .from(receipts)
      .where(and(key(entry, eventId), eq(receipts.state, "queued")))
      .for("update");
    if (!waiting) return false;
    let changed = true;
    if (!result) await tombstone(tx, entry, kind, externalId, new Date());
    else {
      changed = await project(tx, entry, kind, result, effects, receipt.topic !== "inspect", pointPage);
    }
    await tx.update(receipts).set({ state: "done", errorCode: null, dueAt: null }).where(key(entry, eventId));
    return changed;
  });
}
export async function runSupportSync(deps: SupportDeps, only?: Pick<Actor, "orgId" | "connectionId">) {
  const now = new Date();
  // Postgres workers lease one installation at a time. Every write rechecks the opaque
  // lease and the installation revision, even on a timeout or a disabled account.
  const entry = await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .select({ entry: installs })
      .from(installs)
      .innerJoin(accounts, and(eq(accounts.orgId, installs.orgId), eq(accounts.connectionId, installs.connectionId)))
      .innerJoin(schema.organizations, eq(schema.organizations.id, installs.orgId))
      .where(
        and(
          only ? scoped(installs, only) : undefined,
          eq(accounts.enabled, true),
          isNotNull(installs.startedAt),
          openOrg,
          or(isNull(installs.leaseUntil), lte(installs.leaseUntil, now)),
          lte(installs.nextAttempt, now),
        ),
      )
      .orderBy(asc(installs.nextAttempt), asc(installs.connectionId))
      .limit(1)
      .for("update", { of: installs, skipLocked: true });
    if (!row) return null;
    const [locked] = await tx
      .update(installs)
      .set({ lease: crypto.randomUUID(), leaseUntil: at(90_000) })
      .where(scoped(installs, row.entry))
      .returning();
    return locked;
  });
  if (!entry?.lease) return false;
  const open = and(scoped(installs, entry), eq(installs.revision, entry.revision), eq(installs.lease, entry.lease));
  const effects: Effects = [];
  let changed = false;
  let activeReceipt: string | undefined;
  try {
    const access = await readCredential(deps, entry, "workspace");
    const api = intercom(deps, parse(region, entry.region), access.token);
    const pending = await deps.db
      .select()
      .from(receipts)
      .where(and(scoped(receipts, entry), eq(receipts.state, "queued"), lte(receipts.dueAt, now)))
      .orderBy(sql`(${receipts.topic}='inspect') asc`, asc(receipts.dueAt), asc(receipts.receivedAt))
      .limit(2);
    for (const receipt of pending) {
      activeReceipt = receipt.eventId;
      const deferred: Effects = [];
      if (await ingest(deps, entry, api, receipt, deferred)) changed = true;
      effects.push(...deferred);
      activeReceipt = undefined;
    }
    const [account] = await deps.db
      .select()
      .from(accounts)
      .where(and(scoped(accounts, entry), eq(accounts.enabled, true)));
    if (!account) throw stale();
    // A continuous stream of notifications cannot starve a checkpoint, nor vice versa.
    const window = await page(api, entry, account.cursor);
    const committedEffects: Effects = [];
    changed =
      (await deps.db.transaction(async (tx) => {
        const current = await verifyJob(tx, entry);
        if (current.generation !== account.generation || current.cursor !== account.cursor) throw stale();
        let wrote = false;
        for (const item of window.items) {
          if (await project(tx, entry, window.kind, item, committedEffects, account.complete, 0)) wrote = true;
        }
        await tx
          .update(accounts)
          .set({
            cursor: window.following,
            complete: account.complete || !window.following,
            generation: account.generation + 1,
          })
          .where(scoped(accounts, entry));
        await scheduleChecks(tx, entry, now);
        const [next] = await tx
          .select({ due: receipts.dueAt })
          .from(receipts)
          .where(and(scoped(receipts, entry), eq(receipts.state, "queued"), isNotNull(receipts.dueAt)))
          .orderBy(asc(receipts.dueAt))
          .limit(1);
        const delay = window.following
          ? 0
          : Math.max(0, Math.min(60_000, (next?.due?.getTime() ?? Infinity) - Date.now()));
        await tx
          .update(installs)
          .set({
            lease: null,
            leaseUntil: null,
            failures: 0,
            errorCode: null,
            lastSuccess: new Date(),
            nextAttempt: at(delay),
            windowEnd: window.following ? window.until : null,
            watermark: window.following ? entry.watermark : window.until,
          })
          .where(open);
        return wrote;
      })) || changed;
    effects.push(...committedEffects);
  } catch (err) {
    await deps.db.transaction(async (tx) => {
      const [lease] = await tx.select().from(installs).where(open).for("update");
      if (!lease) return;
      const code = errorCode(err);
      const retryAt = at(backoff(lease.failures, err));
      if (activeReceipt) {
        const [receipt] = await tx.select().from(receipts).where(key(lease, activeReceipt));
        if (receipt) {
          const attempt = receipt.attempt + 1;
          const dead = attempt >= 6 && code !== "rate_limited";
          await tx
            .update(receipts)
            .set({ state: dead ? "dead" : "queued", attempt, dueAt: dead ? null : retryAt, errorCode: code })
            .where(key(lease, activeReceipt));
        }
      }
      await tx
        .update(installs)
        .set({ lease: null, leaseUntil: null, errorCode: code, failures: lease.failures + 1, nextAttempt: retryAt })
        .where(open);
    });
  }
  if (changed || effects.length) await committed(deps, entry, effects);
  return true;
}
export async function health(deps: SupportDeps, s: Actor) {
  await requireDeskManager(deps.db, s);
  const entry = await installation(deps.db, s);
  const failed = await deps.db
    .select({
      id: receipts.eventId,
      topic: receipts.topic,
      attempts: receipts.attempt,
      code: receipts.errorCode,
      receivedAt: receipts.receivedAt,
    })
    .from(receipts)
    .where(and(scoped(receipts, s), eq(receipts.state, "dead")))
    .orderBy(desc(receipts.receivedAt))
    .limit(100);
  const [pending] = await deps.db
    .select({ count: sql<number>`count(*)::int` })
    .from(receipts)
    .where(and(scoped(receipts, s), eq(receipts.state, "queued")));
  const budget = await draftBudget(deps.db, entry);
  const [drafts] = await deps.db
    .select({
      ready: sql<number>`count(*) filter (where ${work.data}->>'state'='ready'
        and ${work.data}->>'revision'=${String(entry.revision)}
        and ${work.data}->>'version'=${cases.version}::text)::int`,
      failed: sql<number>`count(*) filter (where ${work.data}->>'state'='failed')::int`,
    })
    .from(work)
    .leftJoin(cases, and(scoped(cases, s), eq(cases.externalId, work.externalId)))
    .where(and(scoped(work, s), eq(work.kind, "suggestion"), sql`${work.expiresAt}>now()`));
  return {
    drafts: { ...budget, ready: drafts?.ready ?? 0, failed: drafts?.failed ?? 0 },
    failed,
    pending: pending?.count ?? 0,
    lastSuccess: entry.lastSuccess,
    code: entry.errorCode,
    watermark: entry.watermark,
    retry: entry.nextAttempt,
  };
}
export async function recover(deps: SupportDeps, s: Actor, eventId?: string) {
  return deps.db.transaction(async (tx) => {
    await requireDeskManager(tx, s);
    const entry = await installation(tx, s, true);
    if (eventId) {
      const [found] = await tx
        .update(receipts)
        .set({ state: "queued", dueAt: new Date(), attempt: 0, errorCode: null })
        .where(and(key(entry, eventId), eq(receipts.state, "dead")))
        .returning();
      if (!found) throw missing();
    }
    if (entry.errorCode !== "rate_limited")
      await tx.update(installs).set({ nextAttempt: new Date() }).where(scoped(installs, s));
    return { scheduled: true };
  });
}
export async function expireSupport(deps: SupportDeps, now = new Date()) {
  const db = deps.db;
  const before = new Date(now.getTime() - 30 * 86400000);
  await db.delete(challenges).where(lt(challenges.expiresAt, now));
  await db.delete(work).where(lt(work.expiresAt, now));
  await db.delete(receipts).where(and(eq(receipts.state, "done"), lt(receipts.receivedAt, before)));
  await db
    .delete(operations)
    .where(and(inArray(operations.state, ["done", "rejected", "cancelled"]), lt(operations.updatedAt, before)));
  await db
    .update(operations)
    .set({ state: "uncertain", reason: "interrupted", updatedAt: now })
    .where(and(eq(operations.state, "sending"), lt(operations.updatedAt, new Date(now.getTime() - 120000))));
  const expired = await db
    .select()
    .from(records)
    .where(
      or(
        lt(records.expiresAt, now),
        sql`exists(select 1 from ${installs} i where i.org_id=${records.orgId} and i.connection_id=${records.connectionId} and (case when ${records.kind}='contact' or ${records.deleted} then ${records.receivedAt} else least(${records.receivedAt},${records.updatedAt}) end) < ${now}::timestamptz-i.retention_days*interval '1 day')`,
      ),
    )
    .limit(500);
  for (const r of expired) {
    await db.transaction(async (tx) => {
      const [removed] = await tx
        .delete(records)
        .where(and(bindVersion(r), eq(records.receivedAt, r.receivedAt)))
        .returning();
      if (!removed || r.kind === "contact") return;
      const keyId = r.kind === "ticket" ? "ticket:" + r.externalId : r.externalId;
      await tx.delete(cases).where(and(scoped(cases, r), eq(cases.externalId, keyId)));
      await tx.delete(links).where(and(scoped(links, r), eq(links.externalId, keyId)));
      await tx.delete(work).where(and(scoped(work, r), eq(work.externalId, keyId)));
    });
  }
  return expired.length;
}
function bindVersion(r: typeof records.$inferSelect) {
  return and(
    scoped(records, r),
    eq(records.kind, r.kind),
    eq(records.externalId, r.externalId),
    eq(records.sourceVersion, r.sourceVersion),
  );
}
