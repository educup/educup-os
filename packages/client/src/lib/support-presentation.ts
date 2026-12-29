import type { Details, Part } from "./support-types";
import { human, type TextFor } from "./support-words";

export const isCustomer = (p: Part) => ["user", "lead", "contact"].includes(p.role);
export const isBot = (p: Part) => p.role === "bot" || (p.ai && !isCustomer(p));

/** A bot can both send a reply and emit routing events in the same second.
 * Classify by content first. Never fold notes, attachments or a redaction into activity. */
export function messageKind(p: Part) {
  if (p.type === "note" || p.type.endsWith("_note") || p.type.startsWith("internal_")) return "note";
  if (
    !p.redacted &&
    !p.body.trim() &&
    !p.attachments.length &&
    !p.tags?.length &&
    !Object.keys(p.translations).length &&
    !["source", "comment", "reply", "message", "sent"].includes(p.type)
  )
    return "event";
  if (isCustomer(p)) return "customer";
  return p.role === "admin" || isBot(p) ? "staff" : "message";
}

type TimelineRow = { part: Part; events?: never } | { events: Part[]; part?: never };
export function timelineRows(parts: Part[], showEvents = true) {
  const rows: TimelineRow[] = [];
  for (const part of parts) {
    if (messageKind(part) !== "event") {
      rows.push({ part });
    } else if (showEvents) {
      const last = rows.at(-1);
      if (last?.events) last.events.push(part);
      else rows.push({ events: [part] });
    }
  }
  return rows;
}

export function sender(l: TextFor, p: Part) {
  if (p.redacted) return l("redacted");
  return (
    p.author || l(isCustomer(p) ? "customer" : isBot(p) ? "botAuthor" : p.role === "admin" ? "operator" : "system")
  );
}

type Related = Details["related"][number];
/** Older servers can return tag-only matches. They are not contact history. */
export function relatedGroups(related: Related[]) {
  return [
    { heading: "linkedCases", cases: related.filter((r) => r.linked) },
    { heading: "contactCases", cases: related.filter((r) => r.contact && !r.linked) },
  ] as const;
}

export function relatedInfo(l: TextFor, r: Related) {
  const kind = l(r.kind === "ticket" || r.externalId.startsWith("ticket:") ? "ticket" : "conversation");
  const id = r.externalId.replace(/^ticket:/, "");
  const title = r.title.trim();
  const named = title && title !== r.externalId && title !== id;
  return {
    title: named ? title : kind + " #" + id,
    subtitle: [named && kind, human(l, r.state)].filter(Boolean).join(" · "),
  };
}

/** Render only projected scalar fields. Identifiers and date-only values are
 * literal text. Only explicit instants with a time zone get a local timestamp. */
export function panelFields(data: Record<string, unknown>, l: TextFor, time: (instant: string) => string) {
  return Object.entries(data).flatMap(([key, value]) => {
    if (value === "" || (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean"))
      return [];
    const raw = human(l, key).replace(/([a-z])([A-Z])/g, "$1 $2");
    const label = raw.charAt(0).toUpperCase() + raw.slice(1);
    const text = typeof value === "boolean" ? l(value ? "yes" : "no") : String(value);
    const instant =
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(text) && Number.isFinite(Date.parse(text));
    return [{ key, label, value: instant ? time(text) : text }];
  });
}
