import { mayOperate } from "@agenteschat/ui/support-access";
import type {
  Account,
  Action,
  AttributeField,
  Details,
  Fields,
  Grant,
  Person,
  Resource,
  Review,
} from "./support-types";

export const actions = [
  "assign",
  "snooze",
  "contactTag",
  "tag",
  "priority",
  "participant",
  "merge",
  "changeType",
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
  contactTag: "triage",
  tag: "triage",
  priority: "triage",
  participant: "triage",
  merge: "triage",
  changeType: "tickets",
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
      (kind === "tag" ||
        kind === "contactTag" ||
        kind === "contact" ||
        ticket === (kind === "ticket" || kind === "changeType")) &&
      (!["contact", "contactTag", "outbound", "merge", "participant"].includes(kind) ||
        (details.contacts.length > 0 && account.policy.grants.includes("contacts"))) &&
      (kind !== "merge" ||
        (details.contacts.length === 1 && details.state !== "closed" && mergeChoices(details).length > 0)) &&
      !(kind === "snooze" && details.state !== "open"),
  );
}
export const actionForm = (details: Pick<Details, "priority" | "ticket" | "contacts">) => ({
  id: "",
  priority: details.priority ?? "none",
  version: 0,
  cc: [] as Person[],
  bcc: [] as Person[],
  type: "admin",
  remove: false,
  date: "",
  subject: "",
  body: "",
  email: "",
  phone: "",
  key: "",
  term: "",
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
  const defined = Object.fromEntries(Object.entries(a.attributes).filter(([, v]) => v !== ""));
  const fields = Object.keys(defined).length ? defined : undefined;
  switch (kind) {
    case "priority":
      return { kind, value: a.priority };
    case "participant":
      return { kind, id: a.id, remove: a.remove };
    case "merge":
      return { kind, id: a.id, version: a.version };
    case "changeType":
      return { kind, typeId: a.ticketId, stateId: a.stateId, fields: defined };
    case "assign":
      return { kind, id: a.id, type: a.type };
    case "snooze":
      return { kind, until: Math.floor(Date.parse(a.date) / 1000) };
    case "contactTag":
      return { kind, contact: a.contact, id: a.id, remove: a.remove };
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
      return { kind, typeId: a.ticketId, title: a.subject, description: a.body, fields: defined };
    case "ticket":
      return { kind, stateId: a.stateId || undefined, assignee: a.assignee || undefined, fields };
    case "outbound":
      return {
        kind,
        subject: a.subject,
        channel: a.channel,
        body: a.body,
        contact: a.contact,
        ...(a.channel === "email" ? { cc: a.cc.map((v) => v.id), bcc: a.bcc.map((v) => v.id) } : {}),
      };
  }
}
export function canReview(kind: Kind, a: ActionForm, now: number, type?: Resource): boolean {
  switch (kind) {
    case "priority":
      return !!a.priority;
    case "merge":
      return !!a.id && !!a.version;
    case "contactTag":
      return !!a.contact && !!a.id;
    case "participant":
    case "assign":
    case "tag":
    case "link":
      return !!a.id;
    case "snooze":
      return Date.parse(a.date) > now;
    case "attributes":
      return !!(a.subject.trim() || filled(a));
    case "contact":
      return !!a.contact && !!(a.name.trim() || a.phone.trim() || a.email.trim());
    case "create":
    case "convert":
    case "changeType":
      return (
        !!(a.ticketId && type && (kind === "changeType" ? a.stateId : a.subject.trim() && a.body.trim())) &&
        !type?.fields?.some(
          (f) =>
            !f.name.startsWith("_default_") &&
            f.required &&
            (a.attributes[f.name] === undefined || a.attributes[f.name] === ""),
        )
      );
    case "ticket":
      return !!(a.stateId || a.assignee || filled(a));
    case "outbound":
      return !!(a.contact && a.body.trim() && a.subject.trim() && !/\{\{[^{}]*\}\}/.test(a.body + a.subject));
  }
}

export function composeNew(account: Account) {
  const grants = account.policy?.grants;
  return (
    account.canWrite &&
    !account.conversationActionsOnly &&
    grants?.includes("outbound") &&
    grants.includes("contacts") &&
    mayOperate(account.policy, "outbound", false)
  );
}
export function contactOptions(data: Details) {
  return data.contacts.map((id) => {
    const p = data.people?.find((v) => v.id === id);
    return { id, name: p ? personName(p) : id };
  });
}
export type FormChange = (value: Partial<ActionForm>) => void;
export function recipientChoices(a: ActionForm, people: Person[]) {
  return people.filter((p) => !!p.email && p.id !== a.contact && ![...a.cc, ...a.bcc].some((x) => x.id === p.id));
}
export function editCatalog(d: Details, a: ActionForm, kind: Kind | undefined, list: Resource[]) {
  const active = kind === "contactTag" ? (d.people?.find((p) => p.id === a.contact)?.tags ?? []) : d.tags;
  const type = list.find((x) => x.id === a.ticketId);
  const fields = (kind === "attributes" ? list : (type?.fields ?? [])).filter((x) => !x.name.startsWith("_default_"));
  const pick = kind === "attributes" || kind === "ticket";
  return {
    types: availableTypes(list, d, kind === "changeType"),
    type,
    fields,
    definitions: pick ? fields.filter((f) => f.name === a.key) : fields,
    pick,
    duplicates: mergeChoices(d),
    tags: (a.remove ? active : list.filter((t) => !active.some((x) => x.id === t.id))).filter((v) =>
      v.name.toLowerCase().includes(a.term.trim().toLowerCase()),
    ),
  };
}
const filled = (a: ActionForm) => Object.values(a.attributes).some((v) => v !== "");
export const personName = (p: Person) => (p.email && p.email !== p.name ? `${p.name} <${p.email}>` : p.name || p.id);
export function mergeChoices(d: Details) {
  return d.related
    .filter((v) => !!v.contact && v.kind === "conversation" && v.state !== "closed" && /^\d+$/.test(v.externalId))
    .map((v) => ({ ...v, id: v.externalId, name: v.title + " · " + v.externalId }));
}
export const priorities = ["none", "low", "medium", "high", "urgent"] as const;
export function availableTypes(list: Resource[], d: Details, change: boolean) {
  return change ? list.filter((v) => v.category === d.ticket?.category && v.id !== d.ticket?.typeId) : list;
}
export function editField(f: AttributeField, value: string) {
  if (!value) return "";
  if (f.type === "boolean") return value === "true";
  if (["integer", "decimal", "number"].includes(f.type ?? "")) return Number(value);
  if (f.type === "datetime") return Math.floor(Date.parse(value) / 1000);
  return value;
}
export function localDate(ms: number) {
  const d = new Date(ms);
  return new Date(ms - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
/** Round-trip a typed local date so an invalid day cannot roll into the next month. */
export function dayBound(date: string, end: boolean) {
  if (!date) return undefined;
  const d = new Date(date + (end ? "T23:59:59.999" : "T00:00:00"));
  return Number.isFinite(d.getTime()) && localDate(d.getTime()).slice(0, 10) === date ? d.toISOString() : undefined;
}
export function fieldValue(f: AttributeField, value: string | number | boolean | undefined) {
  return f.type === "datetime" && typeof value === "number" && Number.isFinite(value)
    ? localDate(value * 1000)
    : String(value ?? "");
}
export function snoozeChoices(now: number) {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  return [
    Math.ceil(now / 60000) * 60000 + 30 * 60000,
    Math.ceil(now / 60000) * 60000 + 3 * 3600000,
    tomorrow.getTime(),
  ];
}
export function reviewLabels(r: Review) {
  const groups = r.recipients;
  return {
    to: groups?.to?.length ? groups.to.map(personName).join(", ") : r.contacts.join(", "),
    cc: groups?.cc?.map(personName).join(", "),
    bcc: groups?.bcc?.map(personName).join(", "),
  };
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
