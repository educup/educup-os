import { and, asc, eq, inArray, isNull, sql } from "@agenteschat/db";
import { hasRight } from "@agenteschat/ui/support-access";
import { z } from "zod";
import { ForbiddenError, ValidationError } from "../errors";
import type { Action } from "./actions";
import { type Contact, contact, itemPath, type Subject, subject } from "./normalize";
import {
  type Actor,
  authorizeCase,
  authorizeSupport,
  cases,
  links,
  missing,
  parse,
  records,
  type Settings,
  type SupportDeps,
  scoped,
  stale,
} from "./policy";
import { type intercom, list, object } from "./provider";

type Api = ReturnType<typeof intercom>;
type Access = Awaited<ReturnType<typeof authorizeSupport>>;
export type Recipient = { id: string; type: "lead" | "user"; name: string; email?: string };
export type Audience = { to: Recipient[]; cc: Recipient[]; bcc: Recipient[] };
const email = z.email().max(320);
const label = (v: Contact) => ({ id: v.externalId, name: v.name || v.email || v.externalId, email: v.email });
export function sourceRecipients(raw: unknown, access: Access) {
  const readable =
    access.settings.includeContacts &&
    access.settings.fields.includes("email") &&
    access.policy.grants.includes("contacts");
  const source = object(object(raw).source);
  if (!readable || source.redacted === true) return [];
  // Only display headers supplied by the provider. An old To address is not a new recipient.
  const original = list(source.recipients).flatMap((row) => {
    const address = email.safeParse(row.email);
    return (row.type === "to" || row.type === "cc" || row.type === "bcc") && address.success
      ? [{ type: row.type, email: address.data }]
      : [];
  });
  const reply = list(source.reply_to).flatMap((row) => {
    const address = email.safeParse(row.email);
    return address.success ? [{ type: "reply_to", email: address.data }] : [];
  });
  return [...reply, ...original];
}

export async function findPeople(deps: SupportDeps, s: Actor, input: unknown) {
  const q = parse(
    z
      .object({
        text: z.string().trim().max(180).default(""),
        id: z
          .string()
          .regex(/^[a-zA-Z0-9_-]{1,128}$/)
          .optional(),
      })
      .strict(),
    input,
  );
  const { installation, policy, settings } = await authorizeSupport(deps.db, s, "contacts");
  if (
    !settings.includeContacts ||
    (!hasRight(policy, "participants") && !hasRight(policy, "startConversation") && !hasRight(policy, "mergeContacts"))
  )
    throw new ForbiddenError();
  if (!q.id && q.text.length < 2) return [];
  const match = q.text.toLowerCase();
  const result = await deps.db
    .selectDistinctOn([records.externalId], {
      data: records.data,
      externalId: cases.externalId,
      version: cases.version,
    })
    .from(cases)
    .innerJoin(links, and(scoped(links, s), eq(links.externalId, cases.externalId), eq(links.kind, "contact")))
    .innerJoin(
      records,
      and(
        scoped(records, s),
        eq(records.externalId, links.targetId),
        eq(records.kind, "contact"),
        eq(records.deleted, false),
      ),
    )
    .where(
      and(
        scoped(cases, s),
        inArray(cases.queueId, policy.queueIds),
        isNull(cases.reconcileToken),
        sql`${cases.externalId} not like 'ticket:%'`,
        q.id
          ? eq(records.externalId, q.id)
          : sql`(position(${match} in lower(${records.data}->>'name'))>0 or ${settings.fields.includes("email") ? sql`position(${match} in lower(${records.data}->>'email'))>0` : sql`false`})`,
      ),
    )
    .orderBy(asc(records.externalId), sql`${cases.updatedAt} desc`, asc(cases.externalId))
    .limit(20);
  const people = result.map((row) => {
    const c = row.data as Contact;
    return {
      ...label({ ...c, email: settings.fields.includes("email") ? c.email : undefined }),
      externalId: row.externalId,
      version: row.version,
    };
  });
  if ((await authorizeSupport(deps.db, s, "contacts")).installation.revision !== installation.revision) throw stale();
  return people;
}

async function live(api: Api, id: string, settings: Settings, requireEmail: boolean): Promise<Recipient> {
  const raw = object(await api("/contacts/" + id));
  const person = contact(raw, settings);
  if (person.externalId !== id || (requireEmail && !email.safeParse(person.email).success)) throw missing();
  if (requireEmail && raw.unsubscribed_from_emails === true)
    throw new ValidationError("A recipient has opted out of email.", "invalid_request", { issue: "recipientOptOut" });
  if (raw.role && raw.role !== "user" && raw.role !== "lead") throw missing();
  return { ...label(person), type: raw.role === "lead" ? "lead" : "user" };
}
export async function resolveAudience(
  deps: SupportDeps,
  s: Actor,
  api: Api,
  current: Access,
  item: Subject,
  a: Action,
): Promise<Audience> {
  const { settings, policy } = current;
  const readable = settings.includeContacts && policy.grants.includes("contacts");
  const direct =
    a.kind === "outbound" || a.kind === "contactTag"
      ? [a.contact]
      : a.kind === "participant" || a.kind === "contact"
        ? [a.id]
        : a.kind === "reply" || a.kind === "merge"
          ? item.contacts
          : [];
  const cc = a.kind === "outbound" ? a.cc : [];
  const bcc = a.kind === "outbound" ? a.bcc : [];
  const ids = [...direct, ...cc, ...bcc];
  const copy = cc.length + bcc.length > 0;
  const adding = a.kind === "participant" && !a.remove;
  const sending = a.kind === "outbound" && a.channel === "email";
  const result: Audience = { to: [], cc: [], bcc: [] };
  if (!ids.length) return result;
  if (copy && (!sending || !hasRight(policy, "copies"))) throw new ForbiddenError();
  if (new Set(ids).size !== ids.length || ids.length > 16) throw new ValidationError("Review each recipient once.");
  const addresses = new Set<string>();
  for (const id of ids) {
    if (!item.contacts.includes(id)) {
      if (!adding && !cc.includes(id) && !bcc.includes(id)) throw missing();
      const [source] = await findPeople(deps, s, { id });
      if (!source || source.id !== id) throw missing();
      const t = { ...s, externalId: source.externalId, version: source.version };
      const access = await authorizeCase(deps.db, t, "contacts");
      const ref = subject("conversation", await api(itemPath(source.externalId)));
      if (ref.externalId !== source.externalId || !ref.contacts.includes(id) || ref.queueId !== access.item.queueId)
        throw stale();
    }
    if (!readable && a.kind !== "reply") throw new ForbiddenError();
    const person: Recipient = readable ? await live(api, id, settings, sending) : { id, type: "user", name: id };
    if (person.email) {
      const address = person.email.toLowerCase();
      if (sending && addresses.has(address)) throw new ValidationError("Duplicate recipient.");
      addresses.add(address);
    }
    (cc.includes(id) ? result.cc : bcc.includes(id) ? result.bcc : result.to).push(person);
  }
  return result;
}
