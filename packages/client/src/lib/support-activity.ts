import type { ActivityChange, ActivityValue, RelatedChange } from "@agenteschat/ui/support-activity";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { recentView } from "./support-cache";
import type { DeskApi } from "./support-desk";
import type { Details, Part, Target } from "./support-types";
import { human, type TextFor, type Word } from "./support-words";

export type ActivitySource = { target: Target; api: DeskApi; key: readonly unknown[] };

export function linkedActivityTarget(details: Details) {
  const peer = details.kind === "ticket" ? details.externalId.replace(/^ticket:/, "") : "ticket:" + details.externalId;
  const ref = details.related.find((v) => v.linked && v.externalId === peer && v.externalId !== details.externalId);
  return ref && { externalId: ref.externalId, version: ref.version };
}

function missingFrom(p: Part, source: ActivitySource) {
  if (p.redacted || p.change || !p.at) return false;
  return source.target.externalId.startsWith("ticket:")
    ? /^ticket_state_updated_by_(admin|user|workflow)$/.test(p.type)
    : p.type === "conversation_tags_updated";
}

/** Runs only inside visible activity. React Query coalesces all groups for this case.
 * The counterpart is never opened as a conversation or marked read. */
export function needsLinkedActivity(events: Part[], source?: ActivitySource): source is ActivitySource {
  return !!source && events.some((part) => missingFrom(part, source));
}

export function useLinkedActivity(source: ActivitySource) {
  const query = useQuery({
    ...recentView,
    queryKey: source.key,
    refetchOnWindowFocus: false,
    queryFn: ({ signal }) => {
      return source.api.get<RelatedChange[]>("activity", source.target, signal);
    },
  });
  const changes = useMemo(() => new Map(query.data?.map((row) => [row.id, row])), [query.data]);
  return (p: Part) => {
    if (!missingFrom(p, source)) return { change: p.change };
    const other = changes.get(p.id);
    const match = other && other.at === p.at && other.type === p.type;
    return {
      change: !query.isError && match ? other.change : undefined,
      pending: query.isPending,
      failed: query.isError,
    };
  };
}

function eventName(l: TextFor, type: string) {
  if (/^(ticket|conversation)_attribute_updated_by_workflow$/.test(type)) return l("changeByWorkflow");
  if (/^(ticket|conversation)_attribute_updated_by_user$/.test(type)) return l("changeByCustomer");
  if (/^ticket_state_updated_by_(user|workflow)$/.test(type)) return l("ticket_state_updated_by_admin");
  switch (type) {
    case "close":
    case "conversation_closed":
      return l("changeClosed");
    case "open":
      return l("changeOpened");
    case "reopen":
    case "conversation_reopened":
      return l("changeReopened");
    case "unsnoozed":
      return l("changeResumed");
    case "snooze":
      return l("snoozed");
    default:
      return human(l, type);
  }
}

const stateNames = new Map<string, Word>([
  ["open", "open"],
  ["closed", "closed"],
  ["snoozed", "snoozed"],
  ["submitted", "submitted"],
  ["in_progress", "changeProgress"],
  ["resolved", "changeResolved"],
  ["waiting_on_customer", "waiting"],
  ["waiting_on_user", "waiting"],
  ["waiting_on_teammate", "changeWaiting"],
  ["waiting_on_intercom", "changeWaiting"],
]);

function text(l: TextFor, kind: ActivityChange["kind"], value?: ActivityValue) {
  if (value === undefined) return l("changeMissing");
  if (value === null || (typeof value === "string" && !value.trim())) return l("changeEmpty");
  if (typeof value === "boolean") return l(value ? "yes" : "no");
  if (kind === "priority") {
    if (value === "priority" || value === "high") return l("high");
    if (value === "not_priority" || value === "normal") return l("changeNormal");
  }
  if (kind === "ticketStatus" || kind === "status") {
    const key = stateNames.get(String(value));
    if (key) return l(key);
  }
  return String(value);
}

function brief(value: string, size = 44) {
  const short = value.trim().replace(/\s+/g, " ");
  return short.length > size
    ? Array.from(short)
        .slice(0, size - 1)
        .join("")
        .trimEnd() + "…"
    : short;
}

type Fact = { label: string; value: string };
export function describeActivity(
  l: TextFor,
  time: (at: number | null) => string,
  p: Part,
  extra: { change?: ActivityChange; pending?: boolean; failed?: boolean } = {},
) {
  const event = eventName(l, p.type);
  const change = extra.change ?? p.change;
  const facts: Fact[] = [];
  let label = event;
  let summary = "";
  const add = (key: Word, value: string) => facts.push({ label: l(key), value });
  if (!change) {
    if (extra.pending) summary = l("loading");
    else if (extra.failed) summary = l("changeFailed");
    else if (/_attribute_updated_by_|^ticket_state_updated_by_|_tags_updated$|^priority_changed$/.test(p.type))
      add("details", l("changeNone"));
  } else if (change.kind === "tags") {
    label = l("tags");
    const items = [];
    for (const [key, tags] of [
      ["changeAdded", change.added],
      ["changeRemoved", change.removed],
    ] as const) {
      if (tags.length) {
        items.push(l(key) + " · " + brief(tags[0] ?? "", 32) + (tags.length > 1 ? " +" + (tags.length - 1) : ""));
        add(key, tags.join("\n"));
      }
    }
    summary = items.join(" · ");
  } else if (change.kind === "assignee") {
    const target = { team: "changeTeamInbox", admin: "operator", bot: "botAuthor", unassigned: "unassigned" } as const;
    const name = change.name || l(target[change.target]);
    summary = brief(name);
    add("assignee", name);
  } else if (change.kind === "snooze") {
    label = l("snoozeFor");
    summary = time(change.until);
    add("snoozeFor", summary);
  } else {
    label =
      change.kind === "field"
        ? change.field
        : l(change.kind === "ticketStatus" ? "ticketState" : change.kind === "status" ? "changeState" : "sortPriority");
    const before = text(l, change.kind, change.before);
    const after = text(l, change.kind, change.after);
    if (change.before !== undefined && change.after !== undefined) summary = brief(before) + " → " + brief(after);
    else if (change.after !== undefined) summary = brief(after);
    else if (change.before !== undefined) summary = l("changeBefore") + " · " + brief(before);
    if (change.kind === "field") facts.push({ label: l("changeTypeLabel"), value: change.field });
    add("changeBefore", before);
    add("changeAfter", after);
  }
  if (facts.length) {
    add("changeWhat", event);
    add("changeAt", time(p.at));
  }
  return { label: brief(label, 60), summary, facts };
}
