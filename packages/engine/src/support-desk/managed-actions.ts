import { z } from "zod";
import type { Action, Mutation } from "./actions";
import type { Subject } from "./normalize";
import { id, missing, type Settings, short } from "./policy";
import { escaped } from "./writing";

// High-impact actions are deliberately single-resource. The API never accepts a raw
// provider URL or a payload assembled by a client, including during reconciliation.
const name = short.refine((v) => !v.startsWith("_default_") && !/[\p{Cc}]/u.test(v));
const description = z.string().trim().max(1000).optional();
const company = {
  contact: id,
  name,
  website: z
    .url({ protocol: /^https?$/ })
    .max(500)
    .refine((v) => URL.canParse(v) && !new URL(v).username && !new URL(v).password)
    .optional(),
  industry: short.optional(),
  size: z.number().int().min(1).max(2147483647).optional(),
};
const field = {
  typeId: id,
  name,
  description,
  required: z.boolean(),
  visible: z.boolean(),
};
export const managedCommands = [
  z
    .object({
      kind: z.literal("redact"),
      id,
      source: z.boolean(),
      page: z.number().int().min(1).max(100000),
    })
    .strict(),
  z
    .object({
      kind: z.literal("contactCreate"),
      name,
      email: z.email().max(320),
      role: z.enum(["lead", "user"]),
      phone: short.optional(),
    })
    .strict(),
  z.object({ kind: z.literal("contactArchive"), contact: id }).strict(),
  z.object({ kind: z.literal("contactRestore"), contact: id }).strict(),
  z.object({ kind: z.literal("contactDelete"), contact: id }).strict(),
  z.object({ kind: z.literal("profileNoteDelete"), contact: id, company: id.optional(), id }).strict(),
  z.object({ kind: z.literal("companyDelete"), contact: id, id }).strict(),
  z.object({ kind: z.literal("contactNote"), contact: id, body: z.string().trim().min(1).max(8000) }).strict(),
  z.object({ kind: z.literal("companyNote"), contact: id, id, body: z.string().trim().min(1).max(8000) }).strict(),
  z.object({ kind: z.literal("contactMerge"), contact: id, into: id }).strict(),
  z.object({ kind: z.literal("contactBlock"), contact: id }).strict(),
  z.object({ kind: z.literal("companyCreate"), key: id, ...company }).strict(),
  z.object({ kind: z.literal("companyEdit"), id, ...company }).strict(),
  z.object({ kind: z.literal("companyLink"), contact: id, id, remove: z.boolean() }).strict(),
  z
    .object({
      kind: z.literal("typeCreate"),
      name,
      description,
      category: z.enum(["Customer", "Back-office", "Tracker"]),
    })
    .strict(),
  z.object({ kind: z.literal("typeEdit"), typeId: id, name, description, archive: z.boolean().optional() }).strict(),
  z
    .object({
      kind: z.literal("fieldCreate"),
      ...field,
      dataType: z.enum(["string", "integer", "decimal", "boolean", "datetime", "files", "list"]),
      choices: z
        .array(short.refine((v) => !/[,\p{Cc}]/u.test(v)))
        .min(2)
        .max(100)
        .optional(),
    })
    .strict(),
  z.object({ kind: z.literal("fieldEdit"), ...field, id, archive: z.boolean().optional() }).strict(),
] as const;
export type Managed = z.infer<(typeof managedCommands)[number]>;
export const managedKinds = managedCommands.map((c) => c.shape.kind.value);
const kinds = new Set<string>(managedKinds);
export function isManaged(a: Action): a is Managed {
  return kinds.has(a.kind);
}
export function isContactAction(a: Action) {
  return isManaged(a) && ("contact" in a || a.kind === "contactCreate");
}

export function managedMutation(a: Action, item: Subject, settings: Settings, sender: string): Mutation | null {
  if (!isManaged(a)) return null;
  if ("contact" in a && (!settings.includeContacts || !item.contacts.includes(a.contact))) throw missing();
  if (a.kind.startsWith("company") && !settings.fields.includes("companies")) throw missing();
  if ((a.kind.startsWith("field") || a.kind.startsWith("type")) && !settings.includeTickets) throw missing();
  switch (a.kind) {
    case "redact":
      if (item.kind !== "conversation" || (a.source && a.page !== 1)) throw missing();
      return {
        path: "/conversations/redact",
        body: a.source
          ? { type: "source", conversation_id: item.externalId, source_id: a.id }
          : { type: "conversation_part", conversation_id: item.externalId, conversation_part_id: a.id },
      };
    case "contactCreate":
      if (
        !settings.includeContacts ||
        !settings.fields.includes("email") ||
        (a.phone && !settings.fields.includes("phone"))
      )
        throw missing();
      return { path: "/contacts", body: { role: a.role, email: a.email, name: a.name, phone: a.phone } };
    case "contactNote":
    case "companyNote":
      if (!settings.fields.includes("notes")) throw missing();
      return {
        path: (a.kind === "contactNote" ? "/contacts/" + a.contact : "/companies/" + a.id) + "/notes",
        body: { admin_id: sender, body: escaped(a.body) },
      };
    case "contactArchive":
    case "contactRestore":
      return {
        path: "/contacts/" + a.contact + (a.kind === "contactArchive" ? "/archive" : "/unarchive"),
        method: "POST",
      };
    case "profileNoteDelete":
      if (!settings.fields.includes("notes") || (a.company && !settings.fields.includes("companies"))) throw missing();
      return { path: "/notes/" + a.id, method: "DELETE" };
    case "contactDelete":
      return { path: "/contacts/" + a.contact, method: "DELETE" };
    case "companyDelete":
      return { path: "/companies/" + a.id, method: "DELETE" };
    case "contactBlock":
      return { path: "/contacts/" + a.contact + "/block", method: "POST" };
    case "contactMerge":
      if (a.contact === a.into) throw missing();
      return { path: "/contacts/merge", body: { from: a.contact, into: a.into } };
    case "companyCreate":
    case "companyEdit": {
      const attrs = { name: a.name, website: a.website, industry: a.industry, size: a.size };
      return a.kind === "companyCreate"
        ? { path: "/companies", body: { company_id: a.key, ...attrs } }
        : { path: "/companies/" + a.id, method: "PUT", body: attrs };
    }
    case "companyLink": {
      const path = "/contacts/" + a.contact + "/companies";
      return a.remove ? { path: path + "/" + a.id, method: "DELETE" } : { path, body: { id: a.id } };
    }
    case "typeCreate":
      return { path: "/ticket_types", body: { name: a.name, description: a.description, category: a.category } };
    case "typeEdit":
      return {
        path: "/ticket_types/" + a.typeId,
        method: "PUT",
        body: { name: a.name, description: a.description, archived: a.archive },
      };
    case "fieldCreate":
    case "fieldEdit": {
      const path = "/ticket_types/" + a.typeId + "/attributes";
      const attrs = {
        name: a.name,
        description: a.description,
        required_to_create: a.required,
        visible_to_contacts: a.visible,
      };
      if (a.kind === "fieldEdit")
        return { path: path + "/" + a.id, method: "PUT", body: { ...attrs, archived: a.archive } };
      if (
        (a.dataType === "list") !== !!a.choices ||
        (a.choices && new Set(a.choices.map((v) => v.toLowerCase())).size !== a.choices.length)
      )
        throw missing();
      return {
        path,
        body: { ...attrs, data_type: a.dataType, visible_on_create: true, list_items: a.choices?.join(",") },
      };
    }
  }
}
