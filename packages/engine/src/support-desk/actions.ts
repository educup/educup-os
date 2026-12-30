import { z } from "zod";
import { ForbiddenError, ValidationError } from "../errors";
import { managedCommands, managedMutation } from "./managed-actions";
import { caseParts, type Subject } from "./normalize";
import type { Audience } from "./people";
import { type Grant, id, parse, type Settings, short } from "./policy";
import type { Call, Directory } from "./provider";
import { escaped, formatted, marksSchema } from "./writing";

const fields = z
  .record(
    z
      .string()
      .trim()
      .min(1)
      .max(150)
      .refine((v) => !["__proto__", "prototype", "constructor"].includes(v)),
    z.union([z.string().max(1000), z.number().finite(), z.boolean()]),
  )
  .refine((v) => Object.keys(v).length <= 40);
const file = z
  .object({
    name: z
      .string()
      .min(1)
      .max(160)
      .regex(/^[^\p{Cc}/\\]+$/u),
    type: z.enum([
      "image/jpeg",
      "image/png",
      "image/gif",
      "image/webp",
      "text/plain",
      "application/pdf",
      "text/csv",
      "application/zip",
    ]),
    data: z.string().min(4).max(5_600_000).base64(),
  })
  .strict();
const text = z
  .string()
  .trim()
  .min(1)
  .max(25000)
  .refine((v) => !/\{\{[^{}]*\}\}/.test(v), "Resolve the template fields before review.");
const delivery = { body: text, attachments: z.array(file).max(6).default([]) };
export const command = z.discriminatedUnion("kind", [
  ...managedCommands,
  z
    .object({
      kind: z.literal("reply"),
      ...delivery,
      options: z.array(z.string().trim().min(1).max(80)).max(5).default([]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("note"),
      ...delivery,
      marks: marksSchema,
      draftRevision: z.string().min(1).max(128).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("outbound"),
      channel: z.enum(["in_app", "email"]),
      body: text,
      subject: short,
      marks: marksSchema,
      contact: id,
      cc: z.array(id).max(5).default([]),
      bcc: z.array(id).max(5).default([]),
    })
    .strict(),
  z.object({ kind: z.literal("priority"), value: z.enum(["none", "low", "medium", "high", "urgent"]) }).strict(),
  z.object({ kind: z.literal("participant"), id, remove: z.boolean().default(false) }).strict(),
  z
    .object({
      kind: z.literal("merge"),
      id: z
        .string()
        .regex(/^[1-9][0-9]{0,15}$/)
        .refine((v) => Number.isSafeInteger(Number(v))),
      version: z.number().int().positive(),
    })
    .strict(),
  z.object({ kind: z.literal("changeType"), typeId: id, stateId: id, fields: fields.default({}) }).strict(),
  z.object({ kind: z.literal("close") }).strict(),
  z.object({ kind: z.literal("open") }).strict(),
  z.object({ kind: z.literal("snooze"), until: z.number().int().positive() }).strict(),
  z.object({ kind: z.literal("assign"), type: z.enum(["admin", "team"]), id: id }).strict(),
  z.object({ kind: z.literal("contactTag"), contact: id, id, remove: z.boolean().default(false) }).strict(),
  z.object({ kind: z.literal("tag"), id, remove: z.boolean().default(false) }).strict(),
  z.object({ kind: z.literal("attributes"), title: short.optional(), fields }).strict(),
  z
    .object({
      kind: z.literal("contact"),
      id,
      name: short.optional(),
      phone: short.optional(),
      email: z.email().max(320).optional(),
      fields: fields.optional(),
    })
    .strict(),
  z
    .object({ kind: z.literal("create"), typeId: id, title: short, description: text, fields: fields.default({}) })
    .strict(),
  z
    .object({ kind: z.literal("convert"), typeId: id, title: short, description: text, fields: fields.default({}) })
    .strict(),
  z.object({ kind: z.literal("link"), id, remove: z.boolean().default(false) }).strict(),
  z
    .object({ kind: z.literal("ticket"), stateId: id.optional(), assignee: id.optional(), fields: fields.optional() })
    .strict(),
]);
export type Action = z.infer<typeof command>;
export const caseKey = z.string().regex(/^(?:ticket:)?[a-zA-Z0-9_-]{1,128}$/);
export const selection = z.object({ externalId: caseKey, version: z.number().int().positive() });
export const intent = selection.extend({ id: z.uuid(), action: command, bulk: z.boolean().default(false) }).strict();
export type Intent = z.infer<typeof intent>;
export const grantFor = (a: Action): Grant => {
  switch (a.kind) {
    case "reply":
    case "note":
    case "outbound":
      return a.kind;
    case "redact":
    case "contactMerge":
    case "contactCreate":
    case "contactArchive":
    case "contactRestore":
    case "contactDelete":
    case "companyDelete":
    case "profileNoteDelete":
    case "contactNote":
    case "companyNote":
    case "contactBlock":
    case "companyCreate":
    case "companyEdit":
    case "companyLink":
    case "attributes":
    case "contact":
      return "edit";
    case "typeCreate":
    case "typeEdit":
    case "fieldCreate":
    case "fieldEdit":
    case "create":
    case "convert":
    case "changeType":
    case "link":
    case "ticket":
      return "tickets";
    default:
      return "triage";
  }
};
export type Mutation = Call & { path: string };
function invalid(): never {
  throw new ValidationError("This action is unavailable for the current case.");
}
function noteFiles(files: z.infer<typeof file>[]) {
  if (files.reduce((size, f) => size + f.data.length, 0) > 5_600_000)
    throw new ValidationError("Choose smaller attachments.");
  return files.map((f) => ({ name: f.name, data: f.data, content_type: f.type }));
}
/** This allowlist is the only outbound mutation adapter. No provider path, sender, arbitrary
 * HTML, attachment URL, or customer-supplied tool name is accepted from the application. */
export function providerAction(
  input: Intent,
  item: Subject,
  sender: string,
  directory: Directory,
  settings: Settings,
  recipients?: Audience,
): Mutation {
  const { action: a } = input;
  const { kind, id } = caseParts(input.externalId);
  const ticket = kind === "ticket";
  const path = "/" + kind + "s/" + id;
  if (kind !== item.kind || item.externalId !== id || (ticket && !settings.includeTickets)) invalid();
  if (input.bulk && !["close", "open", "snooze", "assign", "tag"].includes(a.kind)) invalid();
  const managed = managedMutation(a, item, settings, sender);
  if (managed) return managed;
  if (ticket && !["note", "reply", "ticket", "tag", "contactTag", "contact", "changeType"].includes(a.kind)) invalid();
  const admin = { admin_id: sender };
  switch (a.kind) {
    case "reply":
    case "note": {
      const files = noteFiles(a.attachments);
      const quick = a.kind === "reply" && a.options.length > 0;
      if (quick && (!["chat", "in_app", "inapp", "messenger"].includes(item.channel) || files.length)) invalid();
      if (a.kind === "reply" && ((ticket && item.ticket?.category !== "Customer") || !item.contacts.length)) invalid();
      return {
        path: path + "/reply",
        body: {
          ...admin,
          type: "admin",
          message_type: quick ? "quick_reply" : a.kind === "reply" ? "comment" : "note",
          body: a.kind === "note" ? formatted(a.body, a.marks) : escaped(a.body),
          ...(files.length ? { attachment_files: files } : {}),
          ...(quick ? { reply_options: a.options.map((text, i) => ({ text, uuid: `${input.id}-${i}` })) } : {}),
          ...(ticket ? { cross_post: false } : {}),
        },
      };
    }
    case "outbound": {
      if (
        !item.contacts.includes(a.contact) ||
        !settings.includeContacts ||
        !recipients ||
        recipients.to.length !== 1 ||
        recipients.to[0]?.id !== a.contact ||
        recipients.cc.length !== a.cc.length ||
        recipients.bcc.length !== a.bcc.length
      )
        invalid();
      const address = ({ id, type }: Audience["to"][number]) => ({ id, type });
      return {
        path: "/messages",
        body: {
          message_type: a.channel,
          body: formatted(a.body, a.marks),
          subject: a.subject,
          from: { type: "admin", id: sender },
          to: address(recipients.to[0]),
          ...(a.channel === "email" ? { template: "plain" } : {}),
          ...(a.cc.length ? { cc: recipients.cc.map(address) } : {}),
          ...(a.bcc.length ? { bcc: recipients.bcc.map(address) } : {}),
          create_conversation_without_contact_reply: true,
        },
      };
    }
    case "participant":
      if (
        !settings.includeContacts ||
        item.contacts.includes(a.id) !== a.remove ||
        (a.remove && item.contacts.length < 2)
      )
        invalid();
      return a.remove
        ? { path: path + "/customers/" + a.id, method: "DELETE", body: admin }
        : { path: path + "/customers", body: { ...admin, customer: { intercom_user_id: a.id } } };
    case "priority":
      return { path, method: "PUT", preview: true, body: { priority: a.value } };
    case "merge":
      if (a.id === id || item.contacts.length !== 1 || item.state === "closed") invalid();
      return { path: path + "/merge", body: { merge_into_conversation_id: Number(a.id) } };
    case "changeType":
      if (!ticket || item.ticket?.typeId === a.typeId) invalid();
      return {
        path: path + "/change_type",
        body: { ticket_type_id: a.typeId, ticket_state_id: a.stateId, ticket_attributes: a.fields },
      };
    case "open":
    case "close":
      return {
        path: path + "/parts",
        body: { ...admin, message_type: a.kind, ...(a.kind === "close" ? { type: "admin" } : {}) },
      };
    case "snooze": {
      if (a.until <= Math.floor(Date.now() / 1000) || a.until >= Date.now() / 1000 + 31536000) invalid();
      return { path: path + "/parts", body: { ...admin, message_type: "snoozed", snoozed_until: a.until } };
    }
    case "assign": {
      const known =
        a.type === "team"
          ? directory.teams.some((t) => t.id === a.id)
          : a.id === "0" || directory.admins.some((t) => t.id === a.id && t.has_inbox_seat === true);
      if (!known) invalid();
      return { path: path + "/parts", body: { ...admin, message_type: "assignment", type: a.type, assignee_id: a.id } };
    }
    case "contactTag": {
      if (!settings.includeContacts || !item.contacts.includes(a.contact)) invalid();
      const tags = "/contacts/" + a.contact + "/tags";
      return a.remove ? { path: tags + "/" + a.id, method: "DELETE" } : { path: tags, body: { id: a.id } };
    }
    case "tag":
      return a.remove
        ? { path: path + "/tags/" + a.id, method: "DELETE", body: admin }
        : { path: path + "/tags", body: { ...admin, id: a.id } };
    case "attributes": {
      if (!a.title && !Object.keys(a.fields).length) invalid();
      return { path, method: "PUT", body: { ...(a.title ? { title: a.title } : {}), custom_attributes: a.fields } };
    }
    case "contact": {
      if (!settings.includeContacts || !item.contacts.includes(a.id) || (!a.name && !a.phone && !a.email && !a.fields))
        invalid();
      if (
        (a.email && !settings.fields.includes("email")) ||
        (a.phone && !settings.fields.includes("phone")) ||
        (a.fields && !settings.fields.includes("attributes"))
      )
        throw new ForbiddenError();
      return {
        path: "/contacts/" + a.id,
        method: "PUT",
        body: {
          ...(a.name ? { name: a.name } : {}),
          ...(a.email ? { email: a.email } : {}),
          ...(a.phone ? { phone: a.phone } : {}),
          ...(a.fields ? { custom_attributes: a.fields } : {}),
        },
      };
    }
    case "create":
    case "convert": {
      if (!settings.includeTickets || !item.contacts.length) invalid();
      const attrs = { ...a.fields, _default_title_: a.title, _default_description_: escaped(a.description) };
      return a.kind === "create"
        ? {
            path: "/tickets",
            body: {
              ticket_type_id: a.typeId,
              conversation_to_link_id: id,
              contacts: item.contacts.map((id) => ({ id })),
              ticket_attributes: attrs,
            },
          }
        : { path: path + "/convert", body: { ticket_type_id: a.typeId, attributes: attrs } };
    }
    case "ticket": {
      if (!ticket || (!a.stateId && !a.fields && !a.assignee)) invalid();
      if (a.assignee && !directory.admins.some((ad) => ad.id === a.assignee && ad.has_inbox_seat === true)) invalid();
      return {
        path,
        method: "PUT",
        body: {
          ...(a.stateId ? { ticket_state_id: a.stateId } : {}),
          ...(a.assignee ? { assignee_id: a.assignee } : {}),
          ...(a.fields ? { ticket_attributes: a.fields } : {}),
        },
      };
    }
    case "link": {
      if (!settings.includeTickets) invalid();
      const url = `/tickets/${a.id}/linked_conversations`;
      return a.remove ? { path: url + "/" + id, method: "DELETE" } : { path: url, body: { conversation_id: id } };
    }
    default:
      return invalid();
  }
}
export const normalizedIntent = (v: unknown) => parse(intent, v);
