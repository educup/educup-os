import { and, asc, eq, isNull, lte, or, sql, type Transaction } from "@agenteschat/db";
import {
  accountKey,
  cases,
  hash,
  type Installation,
  links,
  parse,
  receipts,
  records,
  scoped,
  settingsSchema,
} from "./policy";

// Provider searches cannot report a record that disappeared. Every checkpoint also
// budgets a bounded number of independent point reads. Oldest due first, on the
// same durable/backed-off queue as live events. Avoid importing an entire address book.
export async function scheduleChecks(tx: Transaction, s: Installation, now: Date) {
  const settings = parse(settingsSchema, s.settings);
  const account = accountKey(s);
  const pending = (k: ReturnType<typeof sql>, id: ReturnType<typeof sql>) => sql`not exists(
    select 1 from ${receipts} r where r.org_id=${s.orgId} and r.connection_id=${s.connectionId}
    and r.subject=${k} and r.external_id=${id} and r.state in ('queued','dead'))`;
  const due = await tx
    .select({ kind: records.kind, externalId: records.externalId })
    .from(records)
    .where(
      and(
        scoped(records, s),
        eq(records.deleted, false),
        or(
          isNull(records.inspectAt),
          lte(records.inspectAt, now),
          and(isNull(records.searchPage), sql`${records.kind} <> 'contact'`),
        ),
        or(
          eq(records.kind, "conversation"),
          settings.includeTickets ? eq(records.kind, "ticket") : undefined,
          settings.includeContacts ? eq(records.kind, "contact") : undefined,
        ),
        pending(sql`${records.kind}`, sql`${records.externalId}`),
      ),
    )
    .orderBy(
      sql`(${records.searchPage} is null or ${records.searchPage} > 0) desc`,
      asc(records.inspectAt),
      asc(records.receivedAt),
    )
    .limit(4);
  const accessible = new Set(settings.mappings.filter((m) => m.grants.includes("contacts")).flatMap((m) => m.queueIds));
  const contacts =
    settings.includeContacts && accessible.size
      ? await tx
          .selectDistinct({ externalId: links.targetId })
          .from(links)
          .innerJoin(
            cases,
            and(
              eq(cases.orgId, links.orgId),
              eq(cases.connectionId, links.connectionId),
              eq(cases.externalId, links.externalId),
            ),
          )
          .where(
            and(
              scoped(links, s),
              eq(links.kind, "contact"),
              sql`${cases.queueId} = any(array[${sql.join(
                [...accessible].map((v) => sql`${v}`),
                sql`,`,
              )}]::text[])`,
              sql`not exists(select 1 from ${records} r where r.org_id=${s.orgId} and r.connection_id=${s.connectionId} and r.kind='contact' and r.external_id=${links.targetId})`,
              pending(sql`'contact'`, sql`${links.targetId}`),
            ),
          )
          .orderBy(asc(links.targetId))
          .limit(6)
      : [];
  const checks = [...due, ...contacts.map((r) => ({ ...r, kind: "contact" }))];
  if (!checks.length) return;
  await tx
    .insert(receipts)
    .values(
      checks.map((r) => ({
        ...account,
        eventId: "inspect:" + hash(JSON.stringify([r.kind, r.externalId, now.getTime()])),
        subject: r.kind,
        externalId: r.externalId,
        topic: "inspect",
        emittedAt: now,
      })),
    )
    .onConflictDoNothing();
}
