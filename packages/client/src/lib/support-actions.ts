import { mayOperate } from "@agenteschat/ui/support-access";
import type { Account, Action, Details, Fields, Grant, Resource } from "./support-types";

export const actions = [
  "assign",
  "snooze",
  "tag",
  "attributes",
  "contact",
  "outbound",
  "create",
  "convert",
  "link",
  "ticket",
] as const;
export type Kind = (typeof actions)[number];
const grant: Record<Kind, Grant> = {
  assign: "triage",
  snooze: "triage",
  tag: "triage",
  attributes: "edit",
  contact: "edit",
  outbound: "outbound",
  create: "tickets",
  convert: "tickets",
  link: "tickets",
  ticket: "tickets",
};

export function allowedActions(account: Account, details: Details) {
  const ticket = details.kind === "ticket";
  return actions.filter(
    (kind) =>
      account.canWrite &&
      (!account.conversationActionsOnly || (!ticket && (kind === "assign" || kind === "snooze"))) &&
      mayOperate(account.policy, kind, ticket) &&
      account.policy?.grants.includes(grant[kind]) &&
      (kind === "tag" || kind === "contact" || ticket === (kind === "ticket")) &&
      (!(kind === "contact" || kind === "outbound") || details.contacts.length > 0) &&
      !(kind === "snooze" && details.state !== "open"),
  );
}
export const actionForm = (details: Details) => ({
  id: "",
  type: "admin",
  remove: false,
  date: "",
  subject: "",
  body: "",
  email: "",
  phone: "",
  key: "",
  value: "",
  name: "",
  ticketId: details.ticket?.typeId ?? "",
  stateId: "",
  assignee: "",
  attributes: {} as Fields,
  channel: "in_app",
  contact: details.contacts[0] ?? "",
});
export type ActionForm = ReturnType<typeof actionForm>;
/** Assemble a closed payload per action. Invisible inputs from a previous mode must never travel. */
export function operation(kind: Kind, a: ActionForm): Action {
  const fields = a.key.trim() ? { [a.key.trim()]: a.value } : undefined;
  switch (kind) {
    case "assign":
      return { kind, id: a.id, type: a.type };
    case "snooze":
      return { kind, until: Math.floor(Date.parse(a.date) / 1000) };
    case "tag":
    case "link":
      return { kind, id: a.id, remove: a.remove };
    case "attributes":
      return { kind, title: a.subject || undefined, fields: fields ?? {} };
    case "contact":
      return {
        kind,
        id: a.contact,
        name: a.name || undefined,
        email: a.email || undefined,
        phone: a.phone || undefined,
        fields,
      };
    case "create":
    case "convert":
      return { kind, typeId: a.ticketId, title: a.subject, description: a.body, fields: a.attributes };
    case "ticket":
      return { kind, stateId: a.stateId || undefined, assignee: a.assignee || undefined, fields };
    case "outbound":
      return { kind, subject: a.subject, channel: a.channel, body: a.body, contact: a.contact };
  }
}
export function canReview(kind: Kind, a: ActionForm, now: number, type?: Resource): boolean {
  switch (kind) {
    case "assign":
    case "tag":
    case "link":
      return !!a.id;
    case "snooze":
      return Date.parse(a.date) > now;
    case "attributes":
      return !!(a.subject.trim() || a.key.trim());
    case "contact":
      return !!a.contact && !!(a.name.trim() || a.phone.trim() || a.email.trim() || a.key.trim());
    case "create":
    case "convert":
      return (
        !!(a.ticketId && a.subject.trim() && a.body.trim()) &&
        !type?.fields?.some(
          (f) =>
            !f.name.startsWith("_default_") &&
            f.required &&
            (a.attributes[f.name] === undefined || a.attributes[f.name] === ""),
        )
      );
    case "ticket":
      return !!(a.stateId || a.assignee || a.key.trim());
    case "outbound":
      return !!(a.contact && a.body.trim() && a.subject.trim());
  }
}

export const destinations = ["associate", "task", "forum", "channel"] as const;
export type Destination = (typeof destinations)[number];
export const refs = ["task", "message", "forum", "github", "mission", "wiki", "file"] as const;
export function escalation(
  kind: Destination,
  ref: string,
  id: string,
  channelId: string,
  title: string,
  body: string,
  threadId: string,
): Action {
  switch (kind) {
    case "associate":
      return { kind, type: ref, id: id.trim() };
    case "task":
      return { kind, title, body };
    case "forum":
      return { kind, channelId, title, body };
    case "channel":
      return { kind, channelId, body, threadId: threadId.trim() || undefined };
  }
}
