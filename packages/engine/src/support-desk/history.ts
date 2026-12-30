import { hasRight } from "@agenteschat/ui/support-access";
import { z } from "zod";
import { recordAudit } from "../audit";
import { ForbiddenError, ValidationError } from "../errors";
import { markdownToPdf } from "../pdf";
import { caseKey } from "./actions";
import { activeSubject, workspaceApi } from "./detail";
import { caseId, caseParts, conversationPage, isInternalPart, itemPath, type Part, part, subject } from "./normalize";
import {
  type Actor,
  authorizeCase,
  authorizeSupport,
  hash,
  missing,
  parse,
  region,
  type SupportDeps,
  stale,
  type Target,
} from "./policy";
import { external, keyOf, list, object, origin, ProviderError, word } from "./provider";

const limit = 20;
const pageNumber = z.number().int().min(1).max(100000);
const archiveRequest = z.discriminatedUnion("operation", [
  z
    .object({
      operation: z.literal("find"),
      kind: z.enum(["ticket", "conversation"]),
      term: z.string().trim().max(180).default(""),
      from: z.iso.datetime().optional(),
      until: z.iso.datetime().optional(),
      open: z.boolean().optional(),
      email: z.email().max(320).optional(),
      channel: z
        .enum(["email", "conversation", "facebook", "instagram", "phone_call", "whatsapp", "push", "sms", "twitter"])
        .optional(),
      category: z.enum(["request", "task", "tracker"]).optional(),
      priority: z.enum(["none", "low", "medium", "high", "urgent"]).optional(),
      after: z.string().min(1).max(4096).optional(),
    })
    .strict()
    .refine(
      (v) =>
        (!v.term || v.term.length >= 2 || /^\d$/.test(v.term)) &&
        (v.kind === "ticket"
          ? !v.email && !v.channel && !v.priority
          : !v.category && v.term.split(/\s+/).length <= 8) &&
        (!v.from || !v.until || Date.parse(v.from) <= Date.parse(v.until)) &&
        !!(v.term || v.from || v.until || v.email || v.channel || v.category || v.priority || v.open !== undefined),
    ),
  z
    .object({
      operation: z.literal("history"),
      externalId: caseKey,
      updated: z.number().int().positive(),
      page: pageNumber,
    })
    .strict(),
]);
// Remote history is never projected, added to local search, or marked read.
// The provider only searches the source, not the complete transcript.
export async function archive(deps: SupportDeps, s: Actor, input: unknown, signal?: AbortSignal) {
  const request = parse(archiveRequest, input);
  const { policy, settings, installation: entry } = await authorizeSupport(deps.db, s);
  const kind = request.operation === "find" ? request.kind : caseParts(request.externalId).kind;
  if (
    !hasRight(policy, "olderHistory") ||
    !settings.historyDays ||
    (kind === "ticket" && (!settings.includeTickets || !policy.grants.includes("tickets")))
  )
    throw new ForbiddenError();
  const api = await workspaceApi(deps, s, entry.region);
  const cutoff = Math.floor(Date.now() / 1000) - settings.historyDays * 86400;
  const allowed = (item: ReturnType<typeof subject>) => item.updated < cutoff && policy.queueIds.includes(item.queueId);
  const validate = async () => {
    if ((await authorizeSupport(deps.db, s)).installation.revision !== entry.revision) throw stale();
  };
  if (request.operation === "history") {
    const raw = await api(itemPath(request.externalId, request.page), { signal });
    const item = subject(kind, raw);
    if (caseId(item) !== request.externalId || !allowed(item) || item.updated !== request.updated) throw missing();
    const page = item.ticket ? { parts: item.ticket.parts, next: null } : conversationPage(raw, request.page);
    const all = request.page === 1 && item.initial ? [item.initial, ...page.parts] : page.parts;
    await validate();
    return { parts: all.filter((v) => !isInternalPart(v) || policy.grants.includes("note")), next: page.next };
  }
  const root = kind + "s";
  const { term, after } = request;
  if (
    request.email &&
    (!settings.includeContacts || !settings.fields.includes("email") || !policy.grants.includes("contacts"))
  )
    throw new ForbiddenError();
  const from = request.from ? Math.floor(Date.parse(request.from) / 1000) : undefined;
  const through = request.until ? Math.floor(Date.parse(request.until) / 1000) : undefined;
  const end = Math.min(cutoff, through === undefined ? cutoff : through + 1);
  if (from !== undefined && from >= end) return { items: [], next: null };
  type Condition = { field: string; operator: string; value: boolean | number | string };
  const criteria: (Condition | { operator: "OR"; value: Condition[] })[] = [
    { field: "updated_at", operator: "<", value: end },
  ];
  if (from !== undefined) criteria.push({ field: "updated_at", operator: ">", value: from - 1 });
  if (request.open !== undefined) criteria.push({ field: "open", operator: "=", value: request.open });
  if (request.email) criteria.push({ field: "source.author.email", operator: "=", value: request.email });
  if (request.channel) criteria.push({ field: "source.type", operator: "=", value: request.channel });
  if (request.priority) criteria.push({ field: "priority", operator: "=", value: request.priority });
  if (request.category) criteria.push({ field: "category", operator: "=", value: request.category });
  if (/^\d+$/.test(term)) criteria.push({ field: "id", operator: "=", value: term });
  else if (term && kind === "ticket")
    criteria.push({
      operator: "OR",
      value: ["title", "description"].map((field) => ({ field, operator: "~", value: term })),
    });
  else if (term) {
    // The provider indexes each word in source.body separately. Keep every word,
    // with a subject alternative. Two levels, at most 14 filters in the outer AND.
    for (const token of new Set(term.split(/\s+/)))
      criteria.push({
        operator: "OR",
        value: [
          { field: "source.subject", operator: "~", value: token },
          { field: "source.body", operator: "=", value: token },
        ],
      });
  }
  const raw = object(
    await api("/" + root + "/search", {
      signal,
      body: {
        query: { operator: "AND", value: criteria },
        pagination: { per_page: limit, ...(after ? { starting_after: after } : {}) },
      },
    }),
  );
  if (!Array.isArray(raw[root])) throw new ProviderError(502);
  const cursor = word(object(object(raw.pages).next).starting_after, 4096);
  if (cursor && cursor === after) throw new ProviderError(502);
  const base = origin(parse(region, entry.region), true) + "/a/inbox/" + entry.appId + "/inbox/all/";
  const items = list(raw[root])
    .slice(0, limit)
    .flatMap((row) => {
      const result = subject(kind, row);
      if (
        !allowed(result) ||
        result.updated >= end ||
        (from !== undefined && result.updated < from) ||
        (request.open !== undefined && result.open !== request.open)
      )
        return [];
      return [
        {
          externalId: caseId(result),
          title: result.title,
          updated: result.updated,
          channel: result.channel,
          state: result.state,
          url: base + kind + "/" + result.externalId,
        },
      ];
    });
  await validate();
  return { items, next: cursor || null };
}

// Intercom reports the team for each stretch of active handling, never an
// individual operator. A case may previously have belonged to a restricted team.
const intervalStamp = z.iso.datetime({ offset: true });
const handling = z.object({
  team_handling_segments: z.array(
    z.object({
      team: z.object({ id: external }).nullable(),
      started_at: intervalStamp,
      ended_at: intervalStamp.nullable(),
    }),
  ),
});

export async function caseHandling(deps: SupportDeps, s: Target, signal?: AbortSignal) {
  const ensure = async () => {
    const access = await authorizeCase(deps.db, s);
    if (
      s.externalId.startsWith("ticket:") ||
      access.policy.deskRole !== "supervisor" ||
      !hasRight(access.policy, "teamReports")
    )
      throw new ForbiddenError();
    return access;
  };
  const before = await ensure();
  const { api, result, access } = await activeSubject(deps, s, 1, signal);
  if (access.installation.revision !== before.installation.revision) throw stale();
  let raw: unknown;
  try {
    raw = await api("/conversations/" + result.externalId + "/team_handling_segments", { signal });
  } catch (err) {
    if (!(err instanceof ProviderError) || ![403, 404].includes(err.status)) throw err;
    return { available: false, periods: [] };
  }
  const current = await ensure();
  if (current.installation.revision !== before.installation.revision) throw stale();
  const parsed = handling.safeParse(raw);
  if (!parsed.success) throw new ProviderError(502);
  const allowed = new Set(current.policy.queueIds);
  const periods = parsed.data.team_handling_segments.flatMap((v) => {
    const team = v.team ? "team:" + v.team.id : "unassigned";
    if (!allowed.has(team)) return [];
    const start = Date.parse(v.started_at),
      end = v.ended_at === null ? null : Date.parse(v.ended_at);
    if (!Number.isFinite(start) || (end !== null && (!Number.isFinite(end) || end < start)))
      throw new ProviderError(502);
    return [{ team, start, end }];
  });
  return { available: true, periods: periods.sort((a, b) => b.start - a.start) };
}

export async function sideThreads(deps: SupportDeps, s: Target, page: number, signal?: AbortSignal) {
  const access = await authorizeCase(deps.db, s, "note");
  if (!access.policy.grants.includes("chat") || s.externalId.startsWith("ticket:")) throw new ForbiddenError();
  const { api, result } = await activeSubject(deps, s, 1, signal);
  const path =
    "/conversations/" +
    result.externalId +
    "/side_conversations?page=" +
    parse(pageNumber, page) +
    "&per_page=" +
    limit;
  try {
    const raw = object(await api(path, { signal }));
    if (!Array.isArray(raw.side_conversations)) throw new ProviderError(502);
    const threads = list(raw.side_conversations)
      .slice(0, limit)
      .flatMap((t) => {
        const id = keyOf(t.side_conversation_id);
        if (!id) return [];
        const parts = list(t.conversation_parts).map((p) => part(p));
        return [{ id, parts, partial: typeof t.total_count === "number" && parts.length < t.total_count }];
      });
    if ((await authorizeCase(deps.db, s, "note")).installation.revision !== access.installation.revision) throw stale();
    return { available: true, threads, next: object(raw.pages).next ? page + 1 : null };
  } catch (err) {
    if (err instanceof ProviderError && [403, 404].includes(err.status))
      return { available: false, threads: [], next: null };
    throw err;
  }
}

const printable = (p: Part) =>
  !isInternalPart(p) &&
  ["source", "comment", "quick_reply", "quick_reply_received", "message", "email"].includes(p.type);
async function readExportPage(deps: SupportDeps, s: Target, input: unknown, signal?: AbortSignal) {
  const page = parse(pageNumber, input);
  const { policy, installation: entry } = await authorizeCase(deps.db, s);
  if (!hasRight(policy, "downloadCases")) throw new ForbiddenError();
  const { result, pageInfo, access } = await activeSubject(deps, s, page, signal);
  if (access.installation.revision !== entry.revision) throw stale();
  if (result.ticket && result.ticket.category !== "Customer") throw new ForbiddenError();
  const source = page === 1 && result.initial ? [result.initial, ...pageInfo.parts] : pageInfo.parts;
  const messages = source.filter(printable).map((v) => ({
    id: v.id,
    at: v.at,
    author: v.redacted ? "" : v.author || v.role,
    redacted: v.redacted,
    body: v.redacted ? "" : v.body,
    files: v.redacted ? [] : v.attachments.map((file) => file.name),
  }));
  if (result.ticket && page === 1) {
    const description = word(result.attributes._default_description_, 100000);
    if (description)
      messages.unshift({
        id: "description",
        at: result.created,
        author: "",
        body: description,
        redacted: false,
        files: [],
      });
  }
  if (result.ticket && page > 1) throw new ValidationError("Invalid ticket page.");
  return {
    title: result.title,
    channel: result.channel,
    updated: result.updated,
    messages,
    scanned: pageInfo.parts.length,
    total: pageInfo.count,
    next: pageInfo.next,
    snapshot: hash(
      JSON.stringify([
        entry.revision,
        result.updated,
        result.contacts,
        result.state,
        result.partCount,
        result.lastContact,
        result.lastAdmin,
      ]),
    ),
  };
}

export async function exportHistory(deps: SupportDeps, s: Target, input: unknown, signal?: AbortSignal) {
  const { format, locale, zone } = parse(
    z
      .object({
        format: z.enum(["text", "pdf"]),
        zone: z.string().min(1).max(96),
        locale: z.enum(["en", "es", "pt"]),
      })
      .strict(),
    input,
  );
  let clock: Intl.DateTimeFormat;
  try {
    clock = new Intl.DateTimeFormat(locale, { timeZone: zone, dateStyle: "medium", timeStyle: "long" });
  } catch {
    throw new ValidationError("Invalid time zone.");
  }
  const labels = {
    en: ["Public messages only. Attachments are listed by name.", "Removed", "Some messages are unavailable."],
    es: [
      "Solo mensajes públicos. Los adjuntos se indican por nombre.",
      "Eliminado",
      "Hay mensajes que no están disponibles.",
    ],
    pt: ["Somente mensagens públicas. Anexos listados por nome.", "Removido", "Há mensagens indisponíveis."],
  } as const;
  const [info, removed, incomplete] = labels[locale];
  const first = await readExportPage(deps, s, 1, signal);
  let page = first;
  const lines = [first.channel + " · " + s.externalId + " · " + zone, info, ""];
  const seen = new Set<string>();
  let scanned = 0,
    characters = 0;
  const clean = (v: string) => v.replace(/[\r\n]+/g, " ").trim();
  for (;;) {
    if (page.snapshot !== first.snapshot) throw stale();
    scanned += page.scanned;
    for (const message of page.messages) {
      if (seen.has(message.id)) throw stale();
      seen.add(message.id);
      const text = message.redacted ? "[" + removed + "]" : message.body;
      const line = [message.at ? clock.format(message.at * 1000) : null, clean(message.author)]
        .filter(Boolean)
        .join(" · ");
      characters += text.length + line.length + message.files.join(", ").length;
      if (characters > (format === "text" ? 4_000_000 : 900_000))
        throw new ValidationError("This transcript exceeds the export size. Open it in Intercom.");
      lines.push(line, text, ...message.files.map((v) => "📎 " + clean(v)), "");
    }
    if (!page.next) break;
    signal?.throwIfAborted();
    page = await readExportPage(deps, s, page.next, signal);
  }
  const partial = first.total !== null && scanned < first.total;
  if (partial) lines.splice(2, 0, incomplete);
  if (!hasRight((await authorizeCase(deps.db, s)).policy, "downloadCases")) throw new ForbiddenError();
  const title = clean(first.title);
  const text = lines.join("\n");
  const bytes =
    format === "text" ? Buffer.from(title + "\n" + text) : Buffer.from(markdownToPdf(text, { title, plain: true }));
  await recordAudit(deps.db, {
    orgId: s.orgId,
    actor: { type: "person", id: s.userId },
    action: "support.history_exported",
    target: { type: "support_conversation", id: s.connectionId + "/" + s.externalId },
    details: { format, messages: seen.size, partial },
  });
  return {
    name: "support-" + s.externalId.replace(":", "-") + (format === "pdf" ? ".pdf" : ".txt"),
    type: format === "pdf" ? "application/pdf" : "text/plain",
    data: bytes.toString("base64"),
    partial,
  };
}
