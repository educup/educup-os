import type { ActivityChange, ActivityValue } from "@agenteschat/ui/support-activity";
import { isInternalPart, type Part } from "./normalize";
import { epoch, keyOf, list, object, word } from "./provider";

function scalar(v: unknown): ActivityValue | undefined {
  if (v === null || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) return v;
  if (typeof v === "string") return v.length > 2000 ? v.slice(0, 1999) + "…" : v;
  return undefined;
}

function delta(before: unknown, after: unknown) {
  return { before: scalar(before), after: scalar(after) };
}

function labels(input: unknown) {
  const items = Array.isArray(input) ? input.slice(0, 100) : [];
  return [...new Set(items.map((v) => word(v).trim()).filter(Boolean))];
}

type Names = { admins: Map<string, string>; teams: Map<string, string> };
function explain(p: Part, row: Record<string, unknown>, names: Names, ticket: boolean): ActivityChange | undefined {
  if (
    p.redacted ||
    isInternalPart(p) ||
    p.body.trim() ||
    p.attachments.length ||
    p.tags.length ||
    Object.keys(p.translations).length ||
    p.type !== row.part_type ||
    p.id !== keyOf(row.id)
  )
    return;
  const detail = object(row.event_details);
  if (/^(conversation|ticket)_attribute_updated_by_(admin|user|workflow)$/.test(p.type)) {
    const ticketField = p.type.startsWith("ticket_");
    if (ticketField && !ticket) return;
    const event = ticketField ? object(row.updated_attribute_data) : detail;
    const attr = object(event.attribute);
    const field = word(attr.label).trim() || word(attr.name).trim();
    const value = object(event.value);
    const after = Object.hasOwn(value, "label") ? value.label : value.name;
    if (field) return { kind: "field", field, ...delta(value.previous, after) };
  }
  if (p.type === "conversation_tags_updated" || p.type === "ticket_tags_updated") {
    const added = labels(detail.tags_added);
    const removed = labels(detail.tags_removed);
    if (added.length || removed.length) return { kind: "tags", added, removed };
  }
  if (p.type === "priority_changed") {
    const change = delta(detail.previous_priority, detail.current_priority);
    if (change.before !== undefined || change.after !== undefined) return { kind: "priority", ...change };
  }
  if (ticket && /^ticket_state_updated_by_(admin|user|workflow)$/.test(p.type)) {
    const change = delta(row.previous_ticket_state, row.ticket_state);
    if (change.before !== undefined || change.after !== undefined) return { kind: "ticketStatus", ...change };
  }
  if (
    ["assignment", "default_assignment", "away_mode_assignment", "team_assignment", "unassignment"].includes(p.type)
  ) {
    const target = object(row.assigned_to);
    const id = keyOf(target.id);
    if (p.type === "unassignment" || target.id === "0" || target.id === 0)
      return { kind: "assignee", target: "unassigned" };
    if (target.type === "bot")
      return { kind: "assignee", target: "bot", name: id && id === p.authorId ? p.author : undefined };
    if (id && (target.type === "admin" || target.type === "team")) {
      const name = (target.type === "team" ? names.teams : names.admins).get(id);
      return { kind: "assignee", target: target.type, name };
    }
  }
  if (p.type === "snoozed" || p.type === "snooze") {
    const until = epoch(detail.snoozed_until) ?? epoch(row.snoozed_until);
    if (until) return { kind: "snooze", until };
  }
  if (
    [
      "open",
      "close",
      "reopen",
      "conversation_closed",
      "conversation_reopened",
      "snoozed",
      "snooze",
      "unsnoozed",
    ].includes(p.type) &&
    (row.state === "open" || row.state === "closed" || row.state === "snoozed")
  ) {
    return { kind: "status", after: row.state };
  }
}

/** Read-only decoration at the operator boundary. Do not put prior field values in
 * stored subjects, search text, version hashes, exports or assistant context. */
export function explainActivity(parts: Part[], raw: unknown, ticket: boolean, directory: unknown, queues: string[]) {
  const key = ticket ? "ticket_parts" : "conversation_parts";
  const rows = list(object(object(raw)[key])[key]);
  const dir = object(directory);
  const allowed = new Set(queues);
  function names(values: unknown, team = false) {
    const out = new Map<string, string>();
    for (const row of list(values)) {
      const id = keyOf(row.id);
      const name = word(row.name).trim();
      if (id && name && (!team || allowed.has("team:" + id))) out.set(id, name);
    }
    return out;
  }
  const lookup = { admins: names(dir.admins), teams: names(dir.teams, true) };
  return parts.map((p, i) => {
    const change = explain(p, rows[i] ?? {}, lookup, ticket);
    return change ? { ...p, change } : p;
  });
}
