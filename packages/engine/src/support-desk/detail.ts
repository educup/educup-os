import { and, desc, eq, inArray, isNull, ne, or, sql } from "@agenteschat/db";
import { hasRight } from "@agenteschat/ui/support-access";
import type { RelatedChange } from "@agenteschat/ui/support-activity";
import { z } from "zod";
import { explainActivity } from "./activity";
import { conversationFields, ticketType } from "./catalog";
import { expandMacro, macroPage } from "./macros";
import { companyDetails, localArchives } from "./managed-review";
import {
  type Contact,
  caseParts,
  contact,
  conversationPage,
  isInternalPart,
  itemPath,
  type Part,
  type Subject,
  subject,
} from "./normalize";
import { operationHistory } from "./operations";
import { sourceRecipients } from "./people";
import {
  type Actor,
  authorizeCase,
  cases,
  links,
  missing,
  parse,
  readCredential,
  records,
  region,
  type SupportDeps,
  scoped,
  stale,
  type Target,
  work,
} from "./policy";
import { refreshRecord } from "./projection";
import { epoch, intercom, keyOf, list, object, origin, ProviderError, publicUrl, targetId, word } from "./provider";
import { caseJoin } from "./queue";

export async function workspaceApi(deps: SupportDeps, s: Actor, zone: string) {
  const credential = await readCredential(deps, s, "workspace");
  return intercom(deps, parse(region, zone), credential.token);
}
export async function activeSubject(deps: SupportDeps, s: Target, page = 1, signal?: AbortSignal, activity = false) {
  const access = await authorizeCase(deps.db, s);
  const { item, installation: entry, settings, policy } = access;
  const { kind, id } = caseParts(s.externalId);
  if (kind === "ticket" && (!policy.grants.includes("tickets") || !settings.includeTickets)) throw missing();
  const api = await workspaceApi(deps, s, entry.region);
  const raw = await api(itemPath(s.externalId, page), { signal });
  const result = subject(kind, raw);
  if (result.externalId !== id) throw missing();
  if (
    result.queueId !== item.queueId ||
    result.updated * 1000 !== item.updatedAt.getTime() ||
    result.admin !== item.assigneeId ||
    result.state !== item.state
  ) {
    await refreshRecord(deps, entry, kind, raw, true);
    throw stale();
  }
  if ((await authorizeCase(deps.db, s)).installation.revision !== entry.revision) throw missing();
  const pageInfo =
    kind === "ticket"
      ? { parts: result.ticket?.parts ?? [], next: null, count: result.ticket?.parts.length ?? 0 }
      : conversationPage(raw, page);
  const parts: Part[] = activity
    ? explainActivity(pageInfo.parts, raw, kind === "ticket", entry.directory, policy.queueIds)
    : pageInfo.parts;
  return { access, api, result, pageInfo: { ...pageInfo, parts }, recipients: sourceRecipients(raw, access) };
}

/** An originating conversation can omit a ticket status, and the ticket can omit a
 * tag delta. Independently authorize the other case and return only those events. */
export async function readActivity(deps: SupportDeps, s: Target, signal?: AbortSignal): Promise<RelatedChange[]> {
  const { pageInfo } = await activeSubject(deps, s, 1, signal, true);
  return pageInfo.parts.flatMap(({ id, at, type, change }) =>
    at && (change?.kind === "tags" || change?.kind === "ticketStatus") ? [{ id, at, type, change }] : [],
  );
}

async function relatedCases(
  deps: SupportDeps,
  s: Target,
  current: Subject,
  teams: string[],
  tickets: boolean,
  contacts: boolean,
) {
  const direct = and(
    eq(links.orgId, cases.orgId),
    eq(links.connectionId, cases.connectionId),
    eq(links.externalId, cases.externalId),
  );
  const match =
    contacts && current.contacts.length
      ? sql`exists(select 1 from ${links} where ${direct} and ${links.kind}='contact' and ${inArray(links.targetId, current.contacts)})`
      : undefined;
  const linked = sql<boolean>`exists(select 1 from ${links} where ${scoped(links, s)} and (
 (${links.externalId}=${s.externalId} and ${links.kind}=${records.kind} and ${links.targetId}=${records.externalId}) or
 (${links.externalId}=${cases.externalId} and ${links.kind}=${current.kind} and ${links.targetId}=${current.externalId})))`;
  return deps.db
    .select({
      externalId: cases.externalId,
      title: cases.title,
      state: cases.state,
      updatedAt: cases.updatedAt,
      version: cases.version,
      kind: records.kind,
      linked,
      contact: match ? sql<boolean>`${match}` : sql<boolean>`false`,
    })
    .from(cases)
    .innerJoin(records, caseJoin)
    .where(
      and(
        scoped(cases, s),
        inArray(cases.queueId, teams),
        isNull(cases.reconcileToken),
        ne(cases.externalId, s.externalId),
        tickets ? undefined : eq(records.kind, "conversation"),
        // A topic tag can span thousands of different customers. Only actual
        // provider links and authorized contact history belong in this list.
        or(linked, match),
      ),
    )
    .orderBy(desc(linked), desc(cases.updatedAt), cases.externalId)
    .limit(100);
}
export async function readDetail(deps: SupportDeps, s: Target, page: number, signal?: AbortSignal) {
  const { access, result, pageInfo, recipients } = await activeSubject(
    deps,
    s,
    parse(z.number().int().min(1).max(100000), page),
    signal,
    true,
  );
  const { settings, policy, installation: entry } = access;
  const current = page === 1 ? result.initial : null;
  const history: (Part & { page?: number })[] = current
    ? [current, ...pageInfo.parts]
    : page > 1
      ? pageInfo.parts.map((p) => ({ ...p, page }))
      : pageInfo.parts;
  const zone = parse(region, entry.region);
  const base = origin(zone, true) + "/a/inbox/" + entry.appId + "/inbox/all/";
  const names =
    page === 1 && settings.includeContacts && policy.grants.includes("contacts") && result.contacts.length
      ? (
          await deps.db
            .select({ data: records.data })
            .from(records)
            .where(
              and(
                scoped(records, s),
                eq(records.kind, "contact"),
                eq(records.deleted, false),
                inArray(records.externalId, result.contacts),
              ),
            )
        ).map(({ data }) => {
          const p = data as Contact;
          return {
            id: p.externalId,
            tags: p.tags,
            name: p.name || p.externalId,
            email: settings.fields.includes("email") ? p.email : undefined,
          };
        })
      : [];
  const details =
    page === 1
      ? {
          externalId: s.externalId,
          version: s.version,
          kind: result.kind,
          title: result.title,
          team: result.queueId,
          admin: result.admin,
          state: result.state,
          priority: result.priority,
          channel: result.channel,
          recipients,
          originChannel: result.originChannel,
          rating: result.rating,
          updated: result.updated,
          created: result.created,
          waiting: result.waiting,
          snooze: result.snooze,
          aiOutcome: result.aiOutcome,
          ai: result.participated,
          attributes: result.attributes,
          sla: result.sla,
          ownerId: access.item.ownerId,
          ownerSince: access.item.ownerSince,
          resolutionDueAt: access.item.resolutionDueAt,
          phase: word(object(access.item.serviceClock).phase) || null,
          slaDueAt: access.item.slaDueAt,
          slaName: result.slaName,
          tags: result.tags,
          people: names,
          contacts: settings.includeContacts && policy.grants.includes("contacts") ? result.contacts : [],
          ...(settings.includeContacts &&
          hasRight(policy, "archiveContacts") &&
          policy.grants.includes("edit") &&
          policy.grants.includes("contacts")
            ? {
                archivedContacts: (await localArchives(deps, s, s.externalId, result.contacts)).map((v) => v.contact),
              }
            : {}),
          ticket: result.ticket ? { ...result.ticket, parts: undefined } : null,
          url: base + result.kind + "/" + result.externalId,
          related: await relatedCases(
            deps,
            s,
            result,
            policy.queueIds,
            settings.includeTickets && policy.grants.includes("tickets"),
            settings.includeContacts && policy.grants.includes("contacts"),
          ),
          history: await operationHistory(deps, s),
        }
      : null;
  if ((await authorizeCase(deps.db, s)).installation.revision !== entry.revision) throw missing();
  return {
    details,
    parts: policy.grants.includes("note") ? history : history.filter((p) => !isInternalPart(p)),
    next: pageInfo.next,
    count: pageInfo.count,
  };
}

async function optional<T>(fn: () => Promise<T>) {
  try {
    return { state: "ready" as const, value: await fn() };
  } catch (err) {
    if (!(err instanceof ProviderError)) throw err;
    return {
      state:
        err.status === 403
          ? ("forbidden" as const)
          : err.status === 404
            ? ("missing" as const)
            : ("unavailable" as const),
    };
  }
}
export async function contactDetails(
  deps: SupportDeps,
  s: Target,
  id: string,
  signal?: AbortSignal,
  summaryOnly = false,
) {
  const { settings, installation: entry, policy } = await authorizeCase(deps.db, s, "contacts");
  if (!settings.includeContacts) throw missing();
  const { api, result } = await activeSubject(deps, s, 1, signal);
  if (!result.contacts.includes(id)) throw missing();
  const path = "/contacts/" + targetId(id);
  const card = await optional(async () => {
    const raw = await api(path, { signal });
    const parsed = contact(raw, settings);
    if (parsed.externalId !== id) throw missing();
    await refreshRecord(deps, entry, "contact", raw, false);
    return { ...parsed, canSeeMerges: object(raw).role === "user" && hasRight(policy, "mergeContacts") };
  });
  const extras = async (path: string) => {
    const raw = object(await api(path, { signal }));
    return list(raw.data ?? raw.segments ?? raw.notes);
  };
  const options = (kind: "segments" | "companies") =>
    settings.fields.includes(kind) && card.state === "ready"
      ? optional(async () =>
          (await extras(path + "/" + kind)).slice(0, 50).flatMap((v) => {
            const id = keyOf(v.id);
            const name = word(v.name);
            const fields = kind === "companies" && hasRight(policy, "manageCompanies") ? companyDetails(v) : {};
            return id && name ? [{ id, name, ...fields }] : [];
          }),
        )
      : null;
  // Company editors can see the editable fields. A reader sees only names.
  const [segments, companies, notes] = await Promise.all([
    options("segments"),
    options("companies"),
    !summaryOnly && settings.fields.includes("notes") && card.state === "ready"
      ? optional(async () =>
          (await extras(path + "/notes")).slice(0, 50).map((v) => ({
            id: keyOf(v.id),
            at: epoch(v.created_at),
            author: word(object(v.author).name),
            body: word(v.body, 8000),
          })),
        )
      : null,
  ]);
  if ((await authorizeCase(deps.db, s, "contacts")).installation.revision !== entry.revision) throw missing();
  return { card, segments, companies, notes };
}
export async function resources(
  deps: SupportDeps,
  s: Target,
  source: "articles" | "macros" | "tags" | "types" | "attributes" | "companies",
  query: string,
  signal?: AbortSignal,
  after = "",
) {
  const access = await authorizeCase(
    deps.db,
    s,
    source === "types" ? "tickets" : source === "tags" ? "triage" : source === "attributes" ? "edit" : "read",
  );
  const { installation: entry, policy } = access;
  const api = await workspaceApi(deps, s, entry.region);
  const dir = parse((await import("./provider")).directorySchema, entry.directory);
  const admin = dir.admins.find((a) => a.id === (policy.useSharedSender ? dir.me.id : policy.providerAdminId));
  const teams = (admin?.team_ids ?? []).filter((id) => policy.queueIds.includes("team:" + id));
  let next: string | null = null;
  const output = await optional(async () => {
    if (source === "companies") {
      if (
        !access.settings.includeContacts ||
        !access.settings.fields.includes("companies") ||
        !access.settings.writes ||
        access.settings.conversationActionsOnly ||
        !policy.grants.includes("contacts") ||
        !policy.grants.includes("edit") ||
        !hasRight(policy, "manageCompanies")
      )
        throw missing();
      const term = query.trim();
      if (term.length < 2 || term.length > 128) return [];
      // Company search excludes unattached companies. Exact external ID lookup
      // also finds a newly created company before the first contact is attached.
      const matches = object(
        await api("/companies/search", {
          signal,
          body: { query: { field: "name", operator: "~", value: term }, pagination: { per_page: 20 } },
        }),
      );
      const rows = list(matches.data ?? matches.companies).slice(0, 20);
      if (/^[a-zA-Z0-9_-]+$/.test(term)) {
        try {
          const exact = object(await api("/companies?company_id=" + encodeURIComponent(term), { signal }));
          if (exact.company_id === term && !rows.some((c) => c.id === exact.id)) rows.unshift(exact);
        } catch (e) {
          if (!(e instanceof ProviderError && e.status === 404)) throw e;
        }
      }
      return rows.flatMap((row) => {
        const id = keyOf(row.id);
        return id && word(row.name) ? [{ id, name: word(row.name), description: word(row.company_id) }] : [];
      });
    }
    if (source === "attributes")
      return (await conversationFields(api, teams, signal)).map((v) => ({ ...v, id: v.name }));
    if (source === "macros") {
      // Workspace templates are scoped to the active team queue. Intercom macros
      // are still fetched through the sender's provider permissions.
      const local = after
        ? []
        : await deps.db
            .select({ id: work.key, data: work.data })
            .from(work)
            .where(
              and(
                scoped(work, s),
                eq(work.externalId, ""),
                eq(work.kind, "template"),
                eq(work.shared, true),
                sql`${work.data}->>'audience'=${access.item.queueId}`,
                sql`position(${query.trim().toLowerCase()} in lower((${work.data}->>'name')||' '||(${work.data}->>'body')))>0`,
              ),
            )
            .orderBy(desc(work.updatedAt))
            .limit(100);
      const own = local.map((v) => ({
        id: "workspace:" + v.id,
        name: word(object(v.data).name),
        body: word(object(v.data).body, 12000),
        local: true,
      }));
      const remote = await optional(() => macroPage(api, teams, query, parse(z.string().max(4096), after), signal));
      if (remote.state !== "ready" && !own.length)
        throw new ProviderError(remote.state === "forbidden" ? 403 : remote.state === "missing" ? 404 : 503);
      next = remote.state === "ready" ? remote.value.next : null;
      const items = [...own, ...(remote.state === "ready" ? remote.value.items : [])];
      if (!items.some((v) => v.body.includes("{{"))) return items;
      const { result: item } = await activeSubject(deps, s, 1, signal);
      const id = item.contacts.length === 1 ? item.contacts[0] : null;
      const sender = policy.useSharedSender ? dir.me : admin;
      let customer: ReturnType<typeof contact> | undefined;
      if (
        id &&
        access.settings.includeContacts &&
        policy.grants.includes("contacts") &&
        items.some((v) => /\{\{\s*user\./.test(v.body))
      ) {
        const details = await optional(async () =>
          contact(await api("/contacts/" + targetId(id), { signal }), access.settings),
        );
        if (details.state === "ready" && details.value.externalId === id) customer = details.value;
      }
      return items.map((v) => ({
        ...v,
        body: expandMacro(v.body, { item, customer, sender: sender?.name ?? undefined }),
      }));
    }
    const address =
      source === "articles"
        ? "/articles/search?phrase=" + encodeURIComponent(query.slice(0, 180))
        : source === "types"
          ? "/ticket_types"
          : "/" + source;
    const raw = object(await api(address, { signal }));
    const values = list(raw.data ?? raw.macros ?? raw.tags ?? raw.ticket_types ?? raw.articles);
    return values.slice(0, 150).flatMap((v): Record<string, unknown>[] => {
      const id = keyOf(v.id);
      if (!id) return [];
      if (source === "articles")
        return v.state === "published"
          ? [{ id, name: word(v.title), description: word(v.description), url: publicUrl(v.url) }]
          : [];
      if (source === "types") {
        const type = ticketType(v);
        return type ? [type] : [];
      }
      return [{ id, name: word(v.name) }];
    });
  });
  if ((await authorizeCase(deps.db, s)).installation.revision !== entry.revision) throw missing();
  return { ...output, next };
}
