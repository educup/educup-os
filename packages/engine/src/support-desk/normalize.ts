import type { ActivityChange } from "@agenteschat/ui/support-activity";
import { ValidationError } from "../errors";
import { hash, type Settings } from "./policy";
import { epoch, flat, keyOf, list, object, publicUrl, targetId, word } from "./provider";

export type Kind = "conversation" | "ticket" | "contact";
export type Attributes = Record<string, string | boolean | number>;
const names = (value: unknown) =>
  list(value).flatMap((v) => (keyOf(v.id) ? [{ id: targetId(v.id), name: word(v.name) }] : []));
const refs = (v: unknown) => list(v).flatMap((row) => keyOf(row.id) ?? []);
const ids = (v: unknown) => [...new Set(refs(v))];
const channelOf = (v: unknown) => word(object(v).type) || word(v);
const elapsed = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : null);
const rendered = (v: unknown) => word(v, 100000);
export function part(row: Record<string, unknown>, root = false) {
  const author = object(row.author);
  const redacted = row.redacted === true;
  const role = word(author.type);
  const agentAnswer =
    author.from_ai_agent === true ||
    author.is_ai_answer === true ||
    row.from_ai_agent === true ||
    row.is_ai_answer === true;
  return {
    id: keyOf(row.id) ?? (root ? "source" : targetId(row.id)),
    type: root ? "source" : word(row.part_type) || "event",
    at: epoch(row.created_at),
    changed: epoch(row.updated_at),
    tags: redacted ? [] : names(row.tags),
    redacted,
    authorId: redacted ? null : keyOf(author.id),
    author: redacted ? "" : word(author.name),
    role,
    ai: agentAnswer || role === "bot",
    ...(agentAnswer && role === "bot" ? { agentAnswer: true } : {}),
    delivery: redacted ? "" : word(object(row.receipts).overall_state, 40),
    body: redacted ? "" : rendered(row.body),
    attachments: redacted
      ? []
      : list(row.attachments)
          .slice(0, 100)
          .flatMap((a) => {
            const url = publicUrl(a.url);
            if (!url) return [];
            return [
              { url, name: word(a.name) || "attachment", mime: word(a.content_type, 128), bytes: elapsed(a.filesize) },
            ];
          }),
    translations: redacted ? {} : flat(row.translations),
  };
}
export const isInternalPart = (p: Part) =>
  p.type === "note" || p.type.endsWith("_note") || p.type.startsWith("internal_");
export type Part = ReturnType<typeof part> & { change?: ActivityChange };
export function conversationPage(data: unknown, requested: number) {
  const body = object(data);
  const block = object(body.conversation_parts);
  if (!Array.isArray(block.conversation_parts)) throw new ValidationError("Missing conversation history.");
  const parts = list(block.conversation_parts).map((item) => part(item));
  const pages = object(block.pages);
  const next = pages.next;
  const count = elapsed(block.total_count);
  const page = epoch(object(next).page) ?? epoch(next) ?? (typeof next === "string" && next ? requested + 1 : null);
  const more =
    page ??
    ((epoch(pages.total_pages) ?? 0) > requested || (count !== null && count > requested * 100) ? requested + 1 : null);
  if (more !== null && (more !== requested + 1 || !parts.length))
    throw new ValidationError("Unexpected Intercom page.");
  return { parts, next: more, count };
}
const evidence = (v: unknown) => word(v, 80);
export function subject(kind: Exclude<Kind, "contact">, value: unknown) {
  const r = object(value);
  const externalId = targetId(r.id);
  const ticket = kind === "ticket";
  const ticketType = object(r.ticket_type);
  const ticketState = object(r.ticket_state);
  const queueId =
    r.team_assignee_id === null || r.team_assignee_id === 0 ? "unassigned" : "team:" + targetId(r.team_assignee_id);
  const admin = r.admin_assignee_id === 0 ? null : keyOf(r.admin_assignee_id);
  const created = epoch(r.created_at);
  const updated = epoch(r.updated_at);
  if (!updated) throw new ValidationError("Missing provider timestamp.");
  const source = object(r.source);
  const initial = !ticket && Object.keys(source).length ? part({ ...source, created_at: r.created_at }, true) : null;
  const stats = object(r.statistics);
  const ai = object(r.ai_agent);
  const sla = object(r.sla_applied);
  const attrs = flat(ticket ? r.ticket_attributes : r.custom_attributes);
  const state = ticket ? evidence(ticketState.category) || evidence(ticketState.id) : evidence(r.state);
  if (!state) throw new ValidationError("Missing provider state.");
  const linked = list(object(r.linked_objects).data).flatMap((x) => {
    const id = keyOf(x.id);
    return (x.type === "conversation" || x.type === "ticket") && id
      ? [{ kind: x.type as "ticket" | "conversation", id, category: word(x.category) }]
      : [];
  });
  if (
    !ticket &&
    keyOf(object(r.ticket).id) === externalId &&
    !linked.some((v) => v.kind === "ticket" && v.id === externalId)
  ) {
    linked.push({ kind: "ticket", id: externalId, category: "" });
  }
  const tags = names(object(r.tags).tags);
  const contacts = ids(object(r.contacts).contacts);
  const title =
    word(r.title, 512) ||
    word(attrs._default_title_, 512) ||
    (source.redacted === true ? "" : word(source.subject, 512)) ||
    initial?.author ||
    externalId;
  const channels = object(r.channel);
  const originChannel = channelOf(channels.initial) || word(source.type);
  const channel = channelOf(channels.current) || channelOf(r.channel) || originChannel;
  const rating = elapsed(object(r.conversation_rating).rating);
  const record = {
    kind,
    externalId,
    created,
    updated,
    queueId,
    admin,
    title,
    state,
    open: r.open === true,
    waiting: epoch(r.waiting_since),
    snooze: epoch(r.snoozed_until),
    channel,
    originChannel,
    rating: rating && rating <= 5 ? rating : null,
    firstAdmin: epoch(stats.first_admin_reply_at),
    lastClose: epoch(stats.last_close_at),
    priority: word(r.priority) || null,
    attributes: attrs,
    tags,
    contacts,
    linked,
    initial,
    hasAttachments:
      !!initial?.attachments.length ||
      list(object(r.conversation_parts).conversation_parts).some(
        (p) => p.redacted !== true && list(p.attachments).length > 0,
      ),
    participated: typeof r.ai_agent_participated === "boolean" ? r.ai_agent_participated : null,
    aiOutcome: evidence(ai.resolution_state) || null,
    sla: word(sla.sla_status) || null,
    slaName: word(sla.sla_name),
    lastAdmin: epoch(stats.last_admin_reply_at),
    lastContact: epoch(stats.last_contact_reply_at),
    replySeconds: elapsed(stats.time_to_admin_reply),
    closeSeconds: elapsed(stats.time_to_last_close),
    partCount: elapsed(stats.count_conversation_parts),
    ticket: ticket
      ? {
          number: word(r.ticket_id),
          category: word(r.category) || word(ticketType.category),
          type: word(ticketType.name),
          typeId: keyOf(ticketType.id),
          state: word(ticketState.internal_label),
          stateId: keyOf(ticketState.id),
          shared: r.is_shared === true,
          parts: list(object(r.ticket_parts).ticket_parts).map((x) => part(x)),
        }
      : null,
  };
  return record;
}
export type Subject = ReturnType<typeof subject>;
export function draftInbound(item: Subject) {
  const customer = (role: string) => ["user", "contact", "lead"].includes(role);
  if (item.ticket) {
    if (item.ticket.category !== "Customer" || !item.ticket.shared || ["resolved", "closed"].includes(item.state))
      return null;
    const last = item.ticket.parts
      .filter((p) => !p.redacted && p.body && ["comment", "reply", "message"].includes(p.type))
      .at(-1);
    return last?.at && customer(last.role) && (!item.lastAdmin || item.lastAdmin < last.at) ? last.at : null;
  }
  if (item.state !== "open") return null;
  const inbound = item.lastContact ?? (item.initial && customer(item.initial.role) ? item.created : null);
  return inbound && (!item.lastAdmin || item.lastAdmin < inbound) ? inbound : null;
}
export function contact(raw: unknown, settings: Settings) {
  const v = object(raw);
  const see = (field: Settings["fields"][number]) => settings.fields.includes(field);
  return {
    kind: "contact" as const,
    externalId: targetId(v.id),
    name: word(v.name),
    updated: epoch(v.updated_at),
    ...(see("email") ? { email: word(v.email, 320) } : {}),
    ...(see("phone") ? { phone: word(v.phone) } : {}),
    ...(see("externalId") ? { external: keyOf(v.external_id) } : {}),
    ...(see("location") ? { location: flat(v.location) } : {}),
    ...(see("attributes") ? { attributes: flat(v.custom_attributes) } : {}),
    tags: names(object(v.tags).data),
    lastSeen: epoch(v.last_seen_at),
  };
}
export type Contact = ReturnType<typeof contact>;
export function searchText(v: Subject | Contact) {
  if (v.kind === "contact")
    return [v.name, v.email, v.phone, v.external, ...v.tags.map((t) => t.name)]
      .filter(Boolean)
      .join(" ")
      .slice(0, 5000)
      .toLowerCase();
  return [
    v.externalId,
    v.title,
    v.channel,
    v.originChannel,
    ...v.tags.map((t) => t.name),
    v.ticket?.number,
    v.ticket?.type,
    v.ticket?.category,
    v.ticket?.state,
    ...Object.values(v.attributes),
  ]
    .filter(Boolean)
    .join(" ")
    .slice(0, 256000)
    .toLowerCase();
}
export const caseId = (s: Pick<Subject, "externalId" | "kind">) =>
  s.kind === "ticket" ? "ticket:" + s.externalId : s.externalId;
export const caseParts = (externalId: string) =>
  externalId.startsWith("ticket:")
    ? { kind: "ticket" as const, id: targetId(externalId.slice(7)) }
    : { kind: "conversation" as const, id: targetId(externalId) };
export function stamp(s: Subject) {
  // Short-lived file URLs change without a new message. They cannot invalidate a draft.
  return hash(JSON.stringify(s, (k, v) => (k === "url" ? undefined : v)));
}
export const sourcePath = (id: string, page = 1) =>
  `/conversations/${targetId(id)}?display_as=plaintext&page=${page}&per_page=100`;
export const itemPath = (key: string, page = 1) => {
  const { kind, id } = caseParts(key);
  return kind === "ticket" ? `/tickets/${id}` : sourcePath(id, page);
};
