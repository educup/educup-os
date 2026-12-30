import { and, desc, inArray } from "@agenteschat/db";
import { ForbiddenError, ValidationError } from "../errors";
import type { Managed } from "./managed-actions";
import { contact, conversationPage, isInternalPart, itemPath, type Subject, subject } from "./normalize";
import { findPeople } from "./people";
import { type Actor, authorizeCase, hash, missing, operations, type SupportDeps, scoped, stale } from "./policy";
import { noteDetails } from "./profile-note";
import { type Api, keyOf, list, object, ProviderError, word } from "./provider";

type Access = Awaited<ReturnType<typeof authorizeCase>>;
type Raw = Record<string, unknown>;
export const companyDetails = (row: Raw) => ({
  name: word(row.name, 180),
  website: word(row.website, 500),
  industry: word(row.industry, 180),
  size: typeof row.size === "number" ? row.size : undefined,
});
export function typeFields(row: Raw) {
  const group = object(row.ticket_type_attributes);
  return list(group.data ?? group.ticket_type_attributes ?? row.ticket_type_attributes);
}
function single(rows: Raw[], id: string) {
  const matches = rows.filter((v) => keyOf(v.id) === id);
  if (matches.length !== 1 || !matches[0]) throw stale();
  return matches[0];
}
async function resource(api: Api, path: string, id: string) {
  const row = object(await api(path + id));
  if (keyOf(row.id) !== id || row.archived === true || row.blocked === true) throw stale();
  return row;
}
// A 404 alone cannot tell an archived contact from a missing or deleted contact.
// Restore only an archive the same case recorded, while the link is still current.
export async function localArchives(deps: SupportDeps, s: Actor, caseId: string, ids: string[]) {
  if (!ids.length) return [];
  const rows = await deps.db
    .select({
      contact: operations.providerId,
      action: operations.action,
      at: operations.createdAt,
      caseId: operations.externalId,
      id: operations.id,
      state: operations.state,
    })
    .from(operations)
    .where(
      and(
        scoped(operations, s),
        inArray(operations.providerId, ids),
        inArray(operations.action, ["contactArchive", "contactRestore", "contactDelete", "contactBlock"]),
      ),
    )
    .orderBy(desc(operations.createdAt), desc(operations.id));
  return ids.flatMap((id) => {
    const last = rows.find((row) => row.contact === id);
    return last?.caseId === caseId && last.action === "contactArchive" && last.state === "done"
      ? [{ contact: id, receipt: last.id }]
      : [];
  });
}
export async function companyIds(api: Api, contact: string, signal?: AbortSignal) {
  const raw = object(await api("/contacts/" + contact + "/companies", { signal }));
  if (
    !Array.isArray(raw.data) ||
    object(raw.pages).next ||
    raw.has_more === true ||
    (typeof raw.total_count === "number" && raw.total_count > raw.data.length)
  )
    throw missing();
  return list(raw.data).map((v) => keyOf(v.id));
}
const counts = (summary: Raw) => {
  const moved = object(summary.reassignments);
  const count = (key: string) => {
    const n = object(moved[key]).from;
    return Number.isSafeInteger(n) && typeof n === "number" && n >= 0 ? n : undefined;
  };
  return {
    conversations: count("conversations"),
    tickets: count("tickets"),
    notes: count("notes"),
    tags: count("tags"),
    calls: count("phone_calls"),
  };
};
export type Impact = {
  subject: string;
  destination?: string;
  excerpt?: string;
  at?: number | null;
  moves?: ReturnType<typeof counts>;
  before?: Record<string, string | boolean | number | undefined>;
};
function plan(impact: Impact, version: unknown) {
  return { impact, digest: hash(JSON.stringify([impact, version])) };
}
const labelOf = (r: Raw, access: Access) => {
  const v = contact(r, access.settings);
  return [v.name, v.email, v.externalId].filter(Boolean).join(" · ");
};
export async function redactionTarget(
  api: Api,
  item: Subject,
  first: unknown,
  a: Extract<Managed, { kind: "redact" }>,
) {
  if (a.source) {
    if (keyOf(object(object(first).source).id) !== a.id || !item.initial) throw missing();
    return item.initial;
  }
  const raw = a.page === 1 ? first : await api(itemPath(item.externalId, a.page));
  if (a.page !== 1) {
    const check = subject("conversation", raw);
    if (check.externalId !== item.externalId || check.updated !== item.updated || check.queueId !== item.queueId)
      throw stale();
  }
  const matches = conversationPage(raw, a.page).parts.filter((p) => p.id === a.id);
  if (matches.length !== 1 || !matches[0] || matches[0].type === "source") throw missing();
  return matches[0];
}
/** Nothing beyond the review labels leaves the engine. The provider state behind
 * each decision is included in the short-lived, single-use confirmation. */
export async function managedReview(
  deps: SupportDeps,
  s: Actor,
  api: Api,
  access: Access,
  item: Subject,
  raw: unknown,
  a: Managed,
) {
  if (a.kind === "redact") {
    const p = await redactionTarget(api, item, raw, a);
    if (
      (a.source && !["user", "contact", "lead"].includes(p.role)) ||
      p.redacted ||
      !p.body.trim() ||
      (isInternalPart(p) && !access.policy.grants.includes("note"))
    )
      throw missing();
    return plan({ subject: p.author || p.authorId || p.id, at: p.at, excerpt: p.body }, [
      p.type,
      p.id,
      p.changed,
      p.authorId,
      p.attachments.map(({ url: _, ...v }) => v),
    ]);
  }
  if (a.kind === "contactCreate") {
    const found = object(
      await api("/contacts/search", {
        body: { query: { field: "email", operator: "=", value: a.email }, pagination: { per_page: 1 } },
      }),
    );
    if (!Array.isArray(found.data) || found.total_count !== 0 || found.data.length)
      throw new ValidationError("Check for an existing contact.", "invalid_request", { issue: "contactExists" });
    return plan({ subject: a.name, destination: a.email }, [a.role, a.phone]);
  }
  if (a.kind === "contactRestore") {
    const [proof] = await localArchives(deps, s, access.item.externalId, [a.contact]);
    if (!proof) throw missing();
    return plan({ subject: a.contact }, proof.receipt);
  }
  if ("contact" in a) {
    const person = await resource(api, "/contacts/", a.contact);
    const from = labelOf(person, access);
    const personStamp = [from, person.role, person.updated_at];
    if (a.kind === "profileNoteDelete") {
      if (a.company && !(await companyIds(api, a.contact)).includes(a.company)) throw missing();
      const co = a.company ? await resource(api, "/companies/", a.company) : null;
      const note = await resource(api, "/notes/", a.id);
      const selected = noteDetails(note, a.contact, a.company);
      if (!selected.body || selected.truncated || (co && !word(co.name))) throw missing();
      return plan({ subject: co ? word(co.name) + " · " + a.company : from, excerpt: selected.body, at: selected.at }, [
        personStamp,
        co?.updated_at,
        selected.author,
        note.body,
      ]);
    }
    if (
      a.kind === "contactBlock" ||
      a.kind === "contactArchive" ||
      a.kind === "contactDelete" ||
      a.kind === "contactNote"
    )
      return plan({ subject: from }, personStamp);
    if (a.kind === "contactMerge") {
      // Never use an arbitrary ID as the destination. Re-read a permitted
      // conversation and both contacts on review and again on confirmation.
      const [candidate] = await findPeople(deps, s, { id: a.into });
      if (!candidate || candidate.id !== a.into) throw missing();
      const other = await authorizeCase(
        deps.db,
        { ...s, externalId: candidate.externalId, version: candidate.version },
        "contacts",
      );
      const current = subject("conversation", await api(itemPath(candidate.externalId)));
      if (
        current.externalId !== candidate.externalId ||
        !current.contacts.includes(a.into) ||
        current.queueId !== other.item.queueId
      )
        throw stale();
      const into = await resource(api, "/contacts/", a.into);
      if (into.role !== "user" || (person.role !== "user" && person.role !== "lead"))
        throw new ValidationError("Choose a user as the surviving contact.", "invalid_request", { issue: "mergeUser" });
      const result = object(await api("/contacts/merge/preview", { body: { from: a.contact, into: a.into } }));
      if (result.allowed !== true || !result.summary || typeof result.summary !== "object")
        throw new ValidationError("Intercom cannot merge this pair of contacts.", "invalid_request", {
          issue: "mergeRefused",
        });
      return plan({ subject: from, destination: labelOf(into, access), moves: counts(object(result.summary)) }, [
        personStamp,
        into.updated_at,
        candidate.externalId,
        candidate.version,
        result.summary,
      ]);
    }
    if (a.kind === "companyCreate") {
      // POST /companies is an upsert. Never implicitly edit an existing company.
      try {
        await api("/companies?company_id=" + encodeURIComponent(a.key));
        throw new ValidationError("That company already exists.", "invalid_request", { issue: "companyExists" });
      } catch (e) {
        if (!(e instanceof ProviderError && e.status === 404)) throw e;
      }
      return plan({ subject: a.name }, personStamp);
    }
    const linked = await companyIds(api, a.contact);
    if (linked.includes(a.id) !== (a.kind !== "companyLink" || a.remove)) throw stale();
    const co = await resource(api, "/companies/", a.id);
    if (!word(co.name)) throw missing();
    return plan(
      {
        subject: word(co.name),
        destination: from,
        before: a.kind === "companyEdit" || a.kind === "companyDelete" ? companyDetails(co) : undefined,
      },
      [personStamp, co.updated_at, companyDetails(co)],
    );
  }
  if (a.kind === "typeCreate") {
    const rows = object(await api("/ticket_types"));
    const types = list(rows.data ?? rows.ticket_types);
    if (
      !Array.isArray(rows.data ?? rows.ticket_types) ||
      types.some((v) => word(v.name).trim().toLowerCase() === a.name.toLowerCase())
    )
      throw stale();
    return plan({ subject: a.name }, a.category);
  }
  const type = await resource(api, "/ticket_types/", a.typeId);
  const name = word(type.name);
  const fields = typeFields(type);
  if (!name) throw missing();
  if (a.kind === "typeEdit")
    return plan({ subject: name, before: { name, description: word(type.description, 1000) } }, type.updated_at);
  if (
    fields.some(
      (v) =>
        v.archived !== true &&
        word(v.name).trim().toLowerCase() === a.name.toLowerCase() &&
        (a.kind === "fieldCreate" || keyOf(v.id) !== a.id),
    )
  )
    throw stale();
  if (a.kind === "fieldCreate")
    return plan({ subject: name }, [type.updated_at, fields.map((v) => [v.id, v.name, v.archived])]);
  const old = single(fields, a.id);
  if (old.default === true || word(old.name).startsWith("_default_") || old.archived === true)
    throw new ForbiddenError();
  if (!a.visible && old.required_to_create_for_contacts === true)
    throw new ValidationError("This field is required for customers.");
  return plan(
    {
      subject: name,
      destination: word(old.name),
      before: {
        name: word(old.name),
        description: word(old.description, 1000),
        required: old.required_to_create === true,
        visible: old.visible_to_contacts === true,
      },
    },
    [type.updated_at, old],
  );
}
