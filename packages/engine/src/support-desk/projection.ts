import { and, eq, inArray, or, sql, type Transaction } from "@agenteschat/db";
import { publishUserEvent } from "../events";
import type { NotificationDeps } from "../notifications";
import { projectSupportCase, type SupportAccount } from "../support-inbox";
import { reflectResolution } from "./forum-links";
import { caseId, contact, draftInbound, type Kind, searchText, stamp, subject } from "./normalize";
import {
  accountKey,
  accounts,
  cases,
  hash,
  type Installation,
  installation,
  links,
  missing,
  operators,
  parse,
  records,
  type SupportDeps,
  scoped,
  settingsSchema,
  stale,
  work,
} from "./policy";

import { asClock, deadlines, updateClock } from "./service-clock";
import { forgetTranscript, indexTranscript, transcriptPage } from "./transcript";

export type Effects = Array<(deps: NotificationDeps) => Promise<void>>;
export const bindRecord = (s: SupportAccount, kind: Kind, id: string) =>
  and(scoped(records, s), eq(records.kind, kind), eq(records.externalId, id));
export const lifetime = (entry: Installation) => new Date(Date.now() + 86400000 * entry.retentionDays);

export async function verifyJob(tx: Transaction, s: Installation) {
  const current = await installation(tx, s, true);
  const [active] = await tx
    .select()
    .from(accounts)
    .where(and(scoped(accounts, s), eq(accounts.enabled, true)))
    .for("share");
  if (!active || current.revision !== s.revision || (s.lease && current.lease !== s.lease)) throw stale();
  return active;
}
export async function project(
  tx: Transaction,
  entry: Installation,
  kind: Kind,
  data: unknown,
  effects: Effects,
  live = false,
  pointPage = 1,
) {
  const policy = parse(settingsSchema, entry.settings);
  if ((kind === "ticket" && !policy.includeTickets) || (kind === "contact" && !policy.includeContacts)) return false;
  const item = kind === "contact" ? contact(data, policy) : subject(kind, data);
  const key = accountKey(entry);
  const { externalId } = item;
  const updatedAt = new Date((item.updated ?? 0) * 1000);
  if (item.kind !== "contact" && updatedAt.getTime() + entry.retentionDays * 86400000 <= Date.now()) return false;
  const sourceVersion = item.kind === "contact" ? hash(JSON.stringify(item)) : stamp(item);
  const [previous] = await tx
    .select()
    .from(records)
    .where(bindRecord(key, kind, externalId))
    .for("update");
  if (previous && (previous.updatedAt > updatedAt || (previous.deleted && previous.updatedAt >= updatedAt)))
    return false;
  const same = previous?.sourceVersion === sourceVersion;
  if (same && !pointPage) return false;
  const page = pointPage || 1;
  const content = item.kind === "contact" ? null : transcriptPage(item, data, page);
  const searchPage = content?.next === 1 && pointPage ? 0 : (content?.next ?? 0);
  const inspectAt = new Date(searchPage ? 1 : Date.now() + 6 * 3600000);
  if (same || page > 1) {
    if (!previous) return false;
    const current =
      page === 1 || (updatedAt.getTime() === previous.updatedAt.getTime() && previous.searchPage === page);
    if (current && item.kind !== "contact" && content) {
      await indexTranscript(tx, key, item, page, content, false);
    } else if (page > 1 && !current) {
      // A webhook moved the window while the page was in flight. Restart at the root.
      await forgetTranscript(tx, key, kind, externalId);
    }
    await tx
      .update(records)
      .set(current ? { inspectAt, searchPage, search: searchText(item) } : { inspectAt: new Date(), searchPage: 1 })
      .where(bindRecord(key, kind, externalId));
    return false;
  }
  const values = {
    updatedAt,
    deleted: false,
    searchPage,
    inspectAt,
    receivedAt: new Date(),
    data: item,
    sourceVersion,
    search: searchText(item),
    expiresAt:
      item.kind === "contact"
        ? lifetime(entry)
        : new Date(Math.min(updatedAt.getTime(), Date.now()) + entry.retentionDays * 86400000),
  };
  await tx
    .insert(records)
    .values({ ...key, kind, externalId, ...values })
    .onConflictDoUpdate({
      target: [records.orgId, records.connectionId, records.kind, records.externalId],
      set: values,
    });
  if (item.kind === "contact") return true;
  if (content) await indexTranscript(tx, key, item, page, content, true);
  const id = caseId(item);
  await tx
    .delete(links)
    .where(
      and(scoped(links, key), eq(links.externalId, id), inArray(links.kind, ["contact", "ticket", "conversation"])),
    );
  const linked = [...item.contacts.map((id) => ({ kind: "contact", id })), ...item.linked];
  if (linked.length)
    await tx
      .insert(links)
      .values(linked.map((l) => ({ ...key, externalId: id, kind: l.kind, targetId: l.id })))
      .onConflictDoNothing();
  const [account] = await tx.select().from(accounts).where(scoped(accounts, key));
  if (!account) throw missing();
  await projectSupportCase(
    tx,
    key,
    {
      externalId: id,
      title: item.title,
      queueId: item.queueId,
      assigneeId: item.admin,
      state: item.state,
      updatedAt,
      waitingSince: item.waiting ? new Date(item.waiting * 1000) : null,
    },
    effects,
    live && !policy.service,
    policy.service ? null : account.replySlaMinutes,
  );
  if (policy.service && item.kind === "conversation") {
    const where = and(scoped(cases, key), eq(cases.externalId, id));
    const [row] = await tx.select().from(cases).where(where);
    if (row) {
      const before = asClock(row.serviceClock);
      const clock = updateClock(before, item, policy.service, Date.now());
      const owner =
        row.ownerId &&
        policy.mappings.find(
          (m) => m.userId === row.ownerId && m.queueIds.includes(row.queueId) && m.grants.includes("reply"),
        );
      const times = deadlines(clock, policy.service);
      await tx
        .update(cases)
        .set({
          serviceClock: clock,
          ...times,
          ownerId: owner ? row.ownerId : null,
          ownerSince: owner ? row.ownerSince : null,
          slaSentAt: before?.waiting === clock?.waiting ? row.slaSentAt : null,
          resolutionSentAt: clock && clock.opened === before?.opened ? row.resolutionSentAt : null,
        })
        .where(where);
    }
  }

  if (policy.autoDraftFor && policy.assistantId && account.complete) {
    const userId = policy.autoDraftFor;
    const mapping = policy.mappings.find((m) => m.userId === userId);
    const inbound = draftInbound(item);
    // A changed tag, a repeated webhook or a manual refresh must never pay for the same message twice.
    if (
      inbound &&
      inbound * 1000 > Date.now() - 86400000 &&
      inbound * 1000 <= Date.now() + 60_000 &&
      mapping?.grants.includes("assist") &&
      mapping.queueIds.includes(item.queueId) &&
      (!item.ticket || mapping.grants.includes("tickets"))
    ) {
      const [row] = await tx
        .select({ version: cases.version })
        .from(cases)
        .where(
          and(
            scoped(cases, key),
            eq(cases.externalId, id),
            eq(cases.updatedAt, updatedAt),
            eq(cases.queueId, item.queueId),
            // A policy preview never authorizes a historical import of suggestions.
            // A retained job can still follow later case versions after a limit change.
            inbound * 1000 > entry.updatedAt.getTime()
              ? undefined
              : sql`exists(select 1 from ${work} where ${scoped(work, key)} and ${work.externalId}=${id}
                  and ${work.userId}=${userId} and ${work.kind}='suggestion' and ${work.key}=${String(inbound)}
                  and ${work.data}->>'revision'=${String(entry.revision)})`,
          ),
        );
      if (row) {
        // Opening workflows can greet the customer and route the case in separate updates.
        // Anchor the delay to creation so further edits never restart the wait.
        const openingEnds = item.kind === "conversation" && item.created ? item.created + 180 : 0;
        await tx
          .insert(work)
          .values({
            ...key,
            externalId: id,
            userId,
            kind: "suggestion",
            key: String(inbound),
            data: {
              state: "queued",
              revision: entry.revision,
              version: row.version,
              inbound,
              ...(openingEnds > inbound ? { notBefore: openingEnds } : {}),
            },
            expiresAt: new Date(inbound * 1000 + 86400000),
          })
          .onConflictDoUpdate({
            target: [work.orgId, work.connectionId, work.userId, work.externalId, work.kind, work.key],
            // Keep the original expiry and any paid answer. Only its worker can finish a claim.
            // A queued answer must pass a fresh context check before it is visible again.
            set: {
              data: sql`${work.data} || jsonb_build_object('version', ${row.version}::int, 'state',
                case when ${work.data}->>'state'='started' then 'started' else 'queued' end)`,
            },
            setWhere: sql`${work.data}->>'revision'=${String(entry.revision)}
              and ${work.data}->>'version'=${String(row.version - 1)}
              and (${work.data}->>'state' in ('queued','started')
                or (${work.data}->>'state'='ready' and ${work.data}->'candidate'->>'fingerprint' is not null))`,
          });
      }
    }
  }
  await reflectResolution(
    tx,
    entry,
    policy,
    id,
    (previous?.data as { state?: string } | undefined)?.state,
    item.state,
    effects,
  );
  return true;
}
/** A missing provider record suppresses old notifications. Keep a short tombstone so a
 * delayed bootstrap page cannot resurrect its contents. Local work is never sent upstream. */
export async function tombstone(tx: Transaction, s: Installation, kind: Kind, externalId: string, when: Date) {
  const values = {
    data: {},
    deleted: true,
    search: "",
    searchPage: 0,
    sourceVersion: "deleted",
    updatedAt: when,
    expiresAt: lifetime(s),
    receivedAt: new Date(),
  };
  const [saved] = await tx
    .insert(records)
    .values({ ...accountKey(s), kind, externalId, ...values })
    .onConflictDoUpdate({
      target: [records.orgId, records.connectionId, records.kind, records.externalId],
      set: values,
      setWhere: sql`${records.updatedAt}<=${when}`,
    })
    .returning();
  if (!saved) return;
  await forgetTranscript(tx, s, kind, externalId);
  const key = kind === "ticket" ? "ticket:" + externalId : externalId;
  if (kind !== "contact") {
    await tx.delete(cases).where(and(scoped(cases, s), eq(cases.externalId, key)));
    await tx
      .delete(work)
      .where(
        and(scoped(work, s), eq(work.externalId, key), inArray(work.kind, ["presence", "suggestion", "snapshot"])),
      );
  }
  await tx
    .delete(links)
    .where(
      and(
        scoped(links, s),
        or(
          kind !== "contact" ? eq(links.externalId, key) : undefined,
          and(eq(links.kind, kind), eq(links.targetId, externalId)),
        ),
      ),
    );
}
export async function committed(
  deps: SupportDeps,
  s: SupportAccount,
  effects: Effects = [],
  type: "support.changed" | "support.work.changed" = "support.changed",
) {
  await Promise.allSettled(effects.map((effect) => effect(deps)));
  if (!deps.pubsub) return;
  // An invalidation only. The next request rechecks the queue and current role before returning anything.
  const rows = await deps.db.select({ userId: operators.userId }).from(operators).where(scoped(operators, s));
  await Promise.allSettled(
    rows.map((row) =>
      type === "support.work.changed"
        ? publishUserEvent(deps.pubsub, s.orgId, row.userId, { type: "support.work.changed" })
        : publishUserEvent(deps.pubsub, s.orgId, row.userId, { type: "support.changed" }),
    ),
  );
}
export async function refreshRecord(deps: SupportDeps, entry: Installation, kind: Kind, value: unknown, live: boolean) {
  const effects: Effects = [];
  const changed = await deps.db.transaction(async (tx) => {
    await verifyJob(tx, { ...entry, lease: null });
    return project(tx, entry, kind, value, effects, live);
  });
  if (changed) await committed(deps, entry, effects);
  return changed;
}
