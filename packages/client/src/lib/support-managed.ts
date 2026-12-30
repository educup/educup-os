import { mayOperate } from "@agenteschat/ui/support-access";
import { useEffect, useMemo, useState } from "react";
import { contactOptions, personName } from "./support-actions";
import { type OpenCase, useCaseRead, usePeople } from "./support-desk";
import type { Account, Action, Contact, Details, Lookup, Part, Resource, Review } from "./support-types";
import type { TextFor, Word } from "./support-words";

const commands = {
  profileNoteDelete: "profileNoteDeleteHint",
  contactCreate: "contactNewHint",
  contactArchive: "contactArchiveHint",
  contactRestore: "contactRestoreHint",
  contactDelete: "contactDeleteHint",
  companyDelete: "companyDeleteHint",
  companyNote: "profileNoteHint",
  contactNote: "profileNoteHint",
  redact: "redactHint",
  contactMerge: "contactMergeHint",
  contactBlock: "contactBlockHint",
  companyLink: "companyLink",
  companyCreate: "companyAfter",
  companyEdit: "companyShared",
  typeCreate: "schemaHint",
  typeEdit: "schemaHint",
  fieldCreate: "schemaHint",
  fieldEdit: "schemaHint",
} as const;
// Notes are removed in context, directly from an authorized profile.
export type ManagedKind = Exclude<keyof typeof commands, "profileNoteDelete">;
const isSchema = (k: ManagedKind) => k.startsWith("type") || k.startsWith("field");
export function managedGroups(account: Account, d: Details) {
  const p = account.policy;
  if (!p || !account.canWrite || account.conversationActionsOnly || p.deskRole !== "supervisor") return [];
  const ticket = d.kind === "ticket";
  if (ticket && !p.grants.includes("tickets")) return [];
  const allowed = (k: ManagedKind) => {
    if (!mayOperate(p, k, ticket)) return false;
    if (isSchema(k)) return !!account.includeTickets && p.grants.includes("tickets");
    if (!p.grants.includes("edit")) return false;
    if (k === "redact") return !ticket;
    if (k === "contactRestore" && !d.archivedContacts?.length) return false;
    if (k === "contactCreate")
      return !!account.includeContacts && p.grants.includes("contacts") && !!account.dataFields?.includes("email");
    if (
      (k === "contactNote" || k === "companyNote") &&
      (!p.grants.includes("note") || !account.dataFields?.includes("notes"))
    )
      return false;
    if (k === "contactArchive" && d.contacts.every((id) => d.archivedContacts?.includes(id))) return false;
    return (
      !!account.includeContacts &&
      p.grants.includes("contacts") &&
      !!d.contacts.length &&
      (!k.startsWith("company") || !!account.dataFields?.includes("companies"))
    );
  };
  return (
    [
      [
        "contacts",
        [
          "contactCreate",
          "contactNote",
          "contactMerge",
          "contactArchive",
          "contactRestore",
          "contactBlock",
          "contactDelete",
        ],
      ],
      ["companies", ["companyLink", "companyCreate", "companyEdit", "companyNote", "companyDelete"]],
      ["managedTicket", ["typeCreate", "typeEdit", "fieldCreate", "fieldEdit"]],
      ["messageBody", ["redact"]],
    ] as const
  ).flatMap(([name, keys]) => {
    const items = keys.filter(allowed);
    return items.length ? [{ name, items }] : [];
  });
}
export const messageKey = (p: Part) => (p.type === "source" ? "s" : "p") + p.id;
export const canRemove = (p: Part) =>
  !p.redacted &&
  !!p.body.trim() &&
  (p.type !== "source" || (p.id !== "source" && ["user", "contact", "lead"].includes(p.role)));
export const removeMessage = (p: Part) => ({
  kind: "redact",
  id: p.id,
  page: p.page ?? 1,
  source: p.type === "source",
});
const formats: Record<string, Word> = {
  string: "schemaText",
  integer: "schemaWhole",
  decimal: "schemaDecimal",
  boolean: "schemaBoolean",
  datetime: "schemaDate",
  list: "schemaList",
  files: "schemaFiles",
};
const categories: Record<string, Word> = {
  Customer: "customer",
  "Back-office": "schemaInternal",
  Tracker: "schemaTracker",
};
const optionLabel = (set: Record<string, Word>, v: string, l: TextFor) => (set[v] ? l(set[v]) : v);
type Option = { id: string; name: string };
export type Control =
  | { kind: "text"; title: Word; value: string; change: (v: string) => void; max: number; multiline?: boolean }
  | { kind: "toggle"; title: Word; value: boolean; change: (v: boolean) => void; hint?: Word }
  | { kind: "select"; title: Word; value: string; change: (v: string) => void; options: Option[] }
  | { kind: "copy"; title: Word; value: string };
const blank = () => ({
  id: "",
  name: "",
  description: "",
  size: "",
  website: "",
  industry: "",
  key: "",
  check: "",
  email: "",
  phone: "",
  role: "lead",
  archive: false,
  visible: false,
  required: false,
  choices: "",
  format: "string",
  category: "Customer",
});
export function useManagedEditor(
  item: OpenCase,
  d: Details,
  kind: ManagedKind,
  l: TextFor,
  time: (v: number | null) => string,
) {
  const [a, set] = useState(blank);
  const edit = (patch: Partial<typeof a>) => set((old) => ({ ...old, ...patch }));
  const linkedContacts = contactOptions(d).filter((p) =>
    kind === "contactRestore" ? d.archivedContacts?.includes(p.id) : !d.archivedContacts?.includes(p.id),
  );
  const [selectedContact, changeContact] = useState(linkedContacts[0]?.id ?? "");
  const contact = linkedContacts.find((v) => v.id === selectedContact)?.id ?? "";
  const [term, search] = useState("");
  const [remove, unlink] = useState(false);
  const [scoped, query] = useState("");
  const [typeId, selectType] = useState("");
  const people = usePeople(item.queue, kind === "contactMerge");
  const companyQuery = kind === "companyLink" && !remove;
  useEffect(() => {
    if (!companyQuery) return;
    const t = setTimeout(() => query(term.trim()), 300);
    return () => clearTimeout(t);
  }, [term, companyQuery]);
  const lookupCompany = companyQuery && term.trim().length >= 2 && scoped === term.trim();
  const linked =
    kind === "companyEdit" || kind === "companyNote" || kind === "companyDelete" || (kind === "companyLink" && remove);
  const details = useCaseRead<Contact>(item, "contact", { contact, summary: 1 }, linked && !!contact);
  const existing = details.data?.companies;
  const companies = existing?.state === "ready" ? existing.value : [];
  const useTypes = isSchema(kind) && kind !== "typeCreate";
  const resources = useCaseRead<Lookup<Resource[]>>(
    item,
    "resources",
    { source: useTypes ? "types" : "companies", query: useTypes ? "" : scoped },
    lookupCompany || useTypes,
  );
  const rows = resources.data?.state === "ready" ? resources.data.value : [];
  const messages = useMemo(() => {
    if (kind !== "redact") return [];
    const q = term.trim().toLowerCase();
    return (item.parts ?? []).filter(
      (p) => canRemove(p) && (!q || p.body.toLowerCase().includes(q) || p.author.toLowerCase().includes(q)),
    );
  }, [kind, item.parts, term]);
  const controls: Control[] = [];
  const text = (title: Word, value: string, change: (v: string) => void, max = 180, multiline = false) =>
    controls.push({ kind: "text", title, value, change, max, multiline });
  const pick = (title: Word, value: string, change: (v: string) => void, options: Option[]) =>
    controls.push({ kind: "select", title, value, change, options });
  const toggle = (title: Word, value: boolean, change: (v: boolean) => void, hint?: Word) =>
    controls.push({ kind: "toggle", title, value, change, hint });
  const titles = (labels: Record<string, Word>) =>
    Object.keys(labels).map((id) => ({ id, name: optionLabel(labels, id, l) }));
  const reset = () => {
    set(blank());
    search("");
    query("");
  };
  let action: Action | undefined;
  let hint: Word | undefined;
  const category = kind.startsWith("company");
  const loading =
    (linked && details.isPending) ||
    ((useTypes || lookupCompany) && resources.isPending) ||
    (kind === "contactMerge" && people.pending);
  const failed =
    (linked && (details.isError || (!details.isPending && existing?.state !== "ready"))) ||
    ((useTypes || lookupCompany) &&
      (resources.isError || (!resources.isPending && resources.data?.state !== "ready"))) ||
    (kind === "contactMerge" && !!people.error);
  const matchesId = (id: string) => {
    controls.push({ kind: "copy", title: "managedId", value: id });
    text("deletionMatch", a.check, (check) => edit({ check }), 128);
    return id.length > 0 && id === a.check.trim();
  };
  if (category || (kind.startsWith("contact") && kind !== "contactCreate")) {
    pick(
      kind === "contactMerge" ? "mergeFrom" : "contact",
      contact,
      (v) => {
        changeContact(v);
        reset();
        people.set("");
      },
      linkedContacts,
    );
  }
  if (kind === "redact") {
    text("managedSearch", term, (v) => {
      search(v);
      edit({ id: "" });
    });
    pick(
      "redactSelect",
      a.id,
      (id) => edit({ id }),
      messages
        .slice(-100)
        .reverse()
        .map((p) => ({
          id: messageKey(p),
          name: [p.author, time(p.at), p.body.slice(0, 95)].filter(Boolean).join(" · "),
        })),
    );
    const p = messages.find((p) => messageKey(p) === a.id);
    if (p) {
      controls.push({ kind: "copy", title: "messageBody", value: p.body });
      action = removeMessage(p);
    } else hint = messages.length ? "redactPick" : "empty";
  } else if (kind === "contactCreate") {
    pick("contactRole", a.role, (role) => edit({ role }), titles({ lead: "contactLead", user: "contactUser" }));
    text("name", a.name, (name) => edit({ name }));
    text("email", a.email, (email) => edit({ email }), 320);
    if (item.queue.account.dataFields?.includes("phone")) text("phone", a.phone, (phone) => edit({ phone }));
    if (a.name.trim() && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a.email.trim()))
      action = { kind, role: a.role, name: a.name.trim(), email: a.email.trim(), phone: a.phone.trim() || undefined };
  } else if (kind === "contactNote") {
    text("note", a.description, (description) => edit({ description }), 8000, true);
    if (contact && a.description.trim()) action = { kind, contact, body: a.description.trim() };
  } else if (
    kind === "contactBlock" ||
    kind === "contactArchive" ||
    kind === "contactRestore" ||
    kind === "contactDelete"
  ) {
    if (contact && (kind !== "contactDelete" || matchesId(contact))) action = { kind, contact };
  } else if (kind === "contactMerge") {
    text("mergeFind", people.text, (v) => {
      people.set(v);
      edit({ id: "" });
    });
    const options = people.items.filter((p) => p.id !== contact);
    if (options.length)
      pick(
        "mergeInto",
        a.id,
        (id) => edit({ id }),
        options.map((p) => ({ id: p.id, name: personName(p) })),
      );
    else hint = people.text.trim().length < 2 ? "managedStart" : "empty";
    if (contact && options.some((p) => p.id === a.id)) action = { kind, contact, into: a.id };
  } else if (category) {
    if (kind === "companyLink")
      toggle("companyLeave", remove, (v) => {
        reset();
        unlink(v);
      });
    if (companyQuery)
      text(
        "companyFind",
        term,
        (v) => {
          search(v);
          edit({ id: "" });
        },
        128,
      );
    const options = linked
      ? companies
      : lookupCompany
        ? rows.map((v) => ({ id: v.id, name: [v.name, v.description].filter(Boolean).join(" · ") }))
        : [];
    if (kind === "companyCreate") text("companyRef", a.key, (key) => edit({ key }), 128);
    else if (options.length)
      pick(
        "companySelect",
        a.id,
        (id) => {
          const co = companies.find((c) => c.id === id);
          set({
            ...blank(),
            id,
            name: co?.name ?? "",
            size: co?.size?.toString() ?? "",
            website: co?.website ?? "",
            industry: co?.industry ?? "",
          });
        },
        options,
      );
    else hint = linked ? "companyNone" : term.trim().length < 2 ? "managedStart" : "empty";
    const selected = options.some((v) => v.id === a.id);
    if (kind === "companyLink") {
      if (contact && selected) action = { kind, contact, id: a.id, remove };
    } else if (kind === "companyDelete") {
      if (contact && selected && matchesId(a.id)) action = { kind, contact, id: a.id };
    } else if (kind === "companyNote") {
      if (selected) text("note", a.description, (description) => edit({ description }), 8000, true);
      if (contact && selected && a.description.trim()) action = { kind, contact, id: a.id, body: a.description.trim() };
    } else if (kind === "companyCreate" || selected) {
      text("name", a.name, (name) => edit({ name }));
      text("companyIndustry", a.industry, (industry) => edit({ industry }));
      text("companySize", a.size, (size) => edit({ size }), 10);
      text("companyWebsite", a.website, (website) => edit({ website }), 500);
      const website = a.website.trim();
      const size = a.size.trim();
      if (
        (website && !/^https?:\/\/[^\s/@]+(?:[/?#]|$)/i.test(website)) ||
        (size && (!/^[1-9]\d*$/.test(size) || Number(size) > 2147483647))
      )
        hint = "companyInvalid";
      else if (contact && a.name.trim() && (kind === "companyEdit" || /^[a-zA-Z0-9_-]+$/.test(a.key.trim())))
        action = {
          kind,
          contact,
          name: a.name.trim(),
          website: website || undefined,
          size: size ? Number(size) : undefined,
          industry: a.industry.trim() || undefined,
          ...(kind === "companyCreate" ? { key: a.key.trim() } : { id: a.id }),
        };
    }
  } else {
    const picked = rows.find((v) => v.id === typeId);
    if (useTypes) {
      if (!rows.length) hint = "empty";
      else
        pick(
          "schemaType",
          typeId,
          (id) => {
            const current = rows.find((v) => v.id === id);
            selectType(id);
            set(
              kind === "typeEdit"
                ? { ...blank(), name: current?.name ?? "", description: current?.description ?? "" }
                : blank(),
            );
          },
          rows,
        );
    }
    const fields = (picked?.fields ?? []).flatMap((f) => (!f.system && f.id ? [{ ...f, id: f.id }] : []));
    const f = fields.find((v) => v.id === a.id);
    if (kind === "fieldEdit" && picked) {
      if (!fields.length) hint = "schemaEmpty";
      else
        pick(
          "schemaField",
          a.id,
          (id) => {
            const current = fields.find((v) => v.id === id);
            set({
              ...blank(),
              id,
              name: current?.name ?? "",
              description: current?.description ?? "",
              visible: !!current?.visible,
              required: !!current?.required,
            });
          },
          fields,
        );
    }
    if (kind === "typeCreate" || (picked && (kind !== "fieldEdit" || f))) {
      text("name", a.name, (name) => edit({ name }));
      text("description", a.description, (description) => edit({ description }), 1000, true);
      const values = { kind, name: a.name.trim(), description: a.description.trim() };
      if (kind === "typeCreate") {
        pick("schemaCategory", a.category, (category) => edit({ category }), titles(categories));
        action = { ...values, category: a.category };
      } else if (kind === "typeEdit") action = { ...values, typeId, archive: a.archive };
      else {
        const changes = { ...values, typeId, required: a.required, visible: a.visible };
        if (kind === "fieldCreate") {
          pick("schemaKind", a.format, (format) => edit({ format, choices: "" }), titles(formats));
          const choices = a.choices
            .split("\n")
            .map((v) => v.trim())
            .filter(Boolean);
          if (a.format === "list") text("schemaOptions", a.choices, (choices) => edit({ choices }), 4000, true);
          if (
            a.format === "list" &&
            (choices.length < 2 ||
              choices.length > 100 ||
              choices.some((v) => v.includes(",") || v.length > 180) ||
              new Set(choices.map((v) => v.toLowerCase())).size !== choices.length)
          )
            hint = "schemaListHint";
          else action = { ...changes, dataType: a.format, choices: a.format === "list" ? choices : undefined };
        } else action = { ...changes, id: a.id, archive: a.archive };
        toggle("schemaRequired", a.required, (required) => edit({ required }));
        if (!f?.requiredByCustomer) toggle("schemaVisible", a.visible, (visible) => edit({ visible }));
      }
      if (kind === "fieldEdit" || kind === "typeEdit")
        toggle("schemaArchive", a.archive, (archive) => edit({ archive }), "schemaArchiveHint");
      if (!values.name || values.name.startsWith("_default_")) action = undefined;
    }
  }
  const warning: Word = kind === "companyLink" ? (remove ? "companyLeave" : "companyJoin") : commands[kind];
  return {
    controls,
    action: !failed && !loading ? action : undefined,
    hint: loading ? ("loading" as const) : failed ? ("managedProblem" as const) : hint,
    warning,
    failed,
    retry: () => (linked ? details.refetch() : kind === "contactMerge" ? people.retry() : resources.refetch()),
  };
}
export function reviewProblem(code?: string): Word {
  switch (code) {
    case "recipientOptOut":
    case "mergeUser":
    case "mergeRefused":
    case "contactExists":
    case "companyExists":
      return code;
    default:
      return "blocked";
  }
}
export function impactView(r: Review, l: TextFor) {
  const info = r.impact;
  const a = r.action;
  if (!info || !Object.hasOwn(commands, a.kind)) return;
  const kind = a.kind as keyof typeof commands;
  const button: Word = kind === "companyLink" ? (a.remove ? "companyLeave" : "companyJoin") : kind;
  const caution =
    kind === "contactMerge" ||
    kind === "profileNoteDelete" ||
    kind === "companyDelete" ||
    kind === "contactDelete" ||
    kind === "contactArchive" ||
    kind === "contactBlock" ||
    kind === "redact" ||
    a.archive === true ||
    button === "companyLeave";
  const display = (key: string, v: unknown) =>
    key === "role"
      ? l(v === "user" ? "contactUser" : "contactLead")
      : typeof v === "boolean"
        ? l(v ? "yes" : "no")
        : Array.isArray(v)
          ? v.join(", ")
          : key === "category"
            ? optionLabel(categories, String(v), l)
            : key === "dataType"
              ? optionLabel(formats, String(v), l)
              : String(v);
  const rows = (pairs: Record<string, unknown>, map: Record<string, Word>) =>
    Object.entries(map).flatMap(([k, v]) =>
      pairs[k] !== undefined && pairs[k] !== "" ? [{ label: l(v), value: display(k, pairs[k]) }] : [],
    );
  const labels = {
    role: "contactRole",
    phone: "phone",
    name: "name",
    description: "description",
    required: "schemaRequired",
    visible: "schemaVisible",
    key: "companyRef",
    website: "companyWebsite",
    industry: "companyIndustry",
    size: "companySize",
    category: "schemaCategory",
    dataType: "schemaKind",
    choices: "schemaOptions",
  } as const;
  return {
    button,
    caution,
    warning: l(
      a.archive === true
        ? "schemaArchiveHint"
        : button === "companyLeave" || button === "companyJoin"
          ? button
          : commands[kind],
    ),
    subject: info.subject,
    destination: info.destination,
    excerpt: info.excerpt,
    at: info.at,
    moves: rows(info.moves ?? {}, {
      conversations: "managedCounts",
      notes: "notes",
      tags: "tags",
      calls: "managedCalls",
      tickets: "tickets",
    }),
    before: rows(info.before ?? {}, labels),
    after: rows(a, labels),
  };
}
