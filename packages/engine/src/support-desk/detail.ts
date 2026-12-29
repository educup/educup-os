import { and, desc, eq, inArray, isNull, ne, or, sql } from "@agenteschat/db";
import { z } from "zod";
import { expandMacro, macroPage } from "./macros";
import { caseParts, contact, conversationPage, itemPath, type Subject, subject } from "./normalize";
import { operationHistory } from "./operations";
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
} from "./policy";
import { refreshRecord } from "./projection";
import { epoch, intercom, keyOf, list, object, origin, ProviderError, publicUrl, targetId, word } from "./provider";
import { caseJoin } from "./queue";

export async function workspaceApi(deps: SupportDeps, s: Actor, zone: string) {
  const credential = await readCredential(deps, s, "workspace");
  return intercom(deps, parse(region, zone), credential.token);
}
export async function activeSubject(deps: SupportDeps, s: Target, page = 1, signal?: AbortSignal) {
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
  return { access, api, result, pageInfo };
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
  const similar = current.tags.length
    ? sql`exists(select 1 from jsonb_array_elements(${records.data}->'tags') tag where tag->>'id'=any(array[${sql.join(
        current.tags.map((t) => sql`${t.id}`),
        sql`,`,
      )}]::text[]))`
    : undefined;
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
        or(linked, match, similar),
      ),
    )
    .orderBy(desc(linked), desc(cases.updatedAt))
    .limit(100);
}
export async function readDetail(deps: SupportDeps, s: Target, page: number, signal?: AbortSignal) {
  const { access, result, pageInfo } = await activeSubject(
    deps,
    s,
    parse(z.number().int().min(1).max(100000), page),
    signal,
  );
  const { settings, policy, installation: entry } = access;
  const current = page === 1 ? result.initial : null;
  const history = current ? [current, ...pageInfo.parts] : pageInfo.parts;
  const zone = parse(region, entry.region);
  const base = origin(zone, true) + "/a/inbox/" + entry.appId + "/inbox/all/";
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
          slaDueAt: access.item.slaDueAt,
          slaName: result.slaName,
          tags: result.tags,
          contacts: settings.includeContacts && policy.grants.includes("contacts") ? result.contacts : [],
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
  return { details, parts: history, next: pageInfo.next, count: pageInfo.count };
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
export async function contactDetails(deps: SupportDeps, s: Target, id: string, signal?: AbortSignal) {
  const { settings, installation: entry } = await authorizeCase(deps.db, s, "contacts");
  if (!settings.includeContacts) throw missing();
  const { api, result } = await activeSubject(deps, s, 1, signal);
  if (!result.contacts.includes(id)) throw missing();
  const path = "/contacts/" + targetId(id);
  const card = await optional(async () => {
    const raw = await api(path, { signal });
    const parsed = contact(raw, settings);
    if (parsed.externalId !== id) throw missing();
    await refreshRecord(deps, entry, "contact", raw, false);
    return parsed;
  });
  const extras = async (path: string) => {
    const raw = object(await api(path, { signal }));
    return list(raw.data ?? raw.segments ?? raw.notes);
  };
  const segments = settings.fields.includes("segments")
    ? await optional(async () =>
        (await extras(path + "/segments")).map((v) => ({ id: keyOf(v.id), name: word(v.name) })),
      )
    : null;
  const notes = settings.fields.includes("notes")
    ? await optional(async () =>
        (await extras(path + "/notes")).slice(0, 50).map((v) => ({
          id: keyOf(v.id),
          at: epoch(v.created_at),
          author: word(object(v.author).name),
          body: word(v.body, 8000),
        })),
      )
    : null;
  if ((await authorizeCase(deps.db, s, "contacts")).installation.revision !== entry.revision) throw missing();
  return { card, segments, notes };
}
export async function resources(
  deps: SupportDeps,
  s: Target,
  source: "articles" | "macros" | "tags" | "types",
  query: string,
  signal?: AbortSignal,
  after = "",
) {
  const access = await authorizeCase(
    deps.db,
    s,
    source === "types" ? "tickets" : source === "tags" ? "triage" : "read",
  );
  const { installation: entry, policy } = access;
  const api = await workspaceApi(deps, s, entry.region);
  const dir = parse((await import("./provider")).directorySchema, entry.directory);
  const admin = dir.admins.find((a) => a.id === policy.providerAdminId);
  const teams = admin?.team_ids ?? [];
  let next: string | null = null;
  const output = await optional(async () => {
    if (source === "macros") {
      const page = await macroPage(api, teams, query, parse(z.string().max(4096), after), signal);
      next = page.next;
      if (!page.items.some((v) => v.body.includes("{{"))) return page.items;
      const { result: item } = await activeSubject(deps, s, 1, signal);
      const id = item.contacts.length === 1 ? item.contacts[0] : null;
      const sender = policy.useSharedSender ? dir.me : admin;
      let customer: ReturnType<typeof contact> | undefined;
      if (
        id &&
        access.settings.includeContacts &&
        policy.grants.includes("contacts") &&
        page.items.some((v) => /\{\{\s*user\./.test(v.body))
      ) {
        const details = await optional(async () =>
          contact(await api("/contacts/" + targetId(id), { signal }), access.settings),
        );
        if (details.state === "ready" && details.value.externalId === id) customer = details.value;
      }
      return page.items.map((v) => ({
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
        if (v.archived === true) return [];
        return [
          {
            id,
            name: word(v.name),
            category: word(v.category),
            fields: list(object(v.ticket_type_attributes).ticket_type_attributes).map((f) => ({
              name: word(f.name),
              type: word(f.data_type),
              required: f.required_to_create === true,
            })),
            states: list(object(v.ticket_states).ticket_states ?? v.ticket_states).map((t) => ({
              id: keyOf(t.id),
              name: word(t.internal_label),
            })),
          },
        ];
      }
      return [{ id, name: word(v.name) }];
    });
  });
  if ((await authorizeCase(deps.db, s)).installation.revision !== entry.revision) throw missing();
  return { ...output, next };
}
