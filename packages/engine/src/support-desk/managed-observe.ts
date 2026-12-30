import { and, eq, inArray } from "@agenteschat/db";
import type { Managed } from "./managed-actions";
import { companyIds, redactionTarget, typeFields } from "./managed-review";
import { itemPath, type Subject, subject } from "./normalize";
import { type Installation, type SupportDeps, scoped, stale, work } from "./policy";
import { committed, type Effects, project, refreshRecord, tombstone, verifyJob } from "./projection";
import { type Api, keyOf, object, word } from "./provider";
import { forgetTranscript } from "./transcript";
import { plain } from "./writing";

type Context = { entry: Installation; api: Api; item: Subject; me: { id: string } };
type Result = { providerId: string | null; verified: boolean };
export async function observeManaged(
  deps: SupportDeps,
  { entry, api, item, me }: Context,
  a: Managed,
  received: unknown,
): Promise<Result> {
  const result = object(received);
  const id = keyOf(result.id);
  const unknown = { providerId: id, verified: false };
  switch (a.kind) {
    case "redact": {
      const raw = await api(itemPath(item.externalId));
      const current = subject("conversation", raw);
      if (current.externalId !== item.externalId) throw stale();
      const part = await redactionTarget(api, current, raw, a);
      if (!part.redacted) return unknown;
      // Providers may redact a page without changing the conversation timestamp.
      // Retire every indexed page and suggestion before rebuilding the first page.
      const effects: Effects = [];
      await deps.db.transaction(async (tx) => {
        await verifyJob(tx, { ...entry, lease: null });
        await forgetTranscript(tx, entry, "conversation", item.externalId);
        await tx
          .delete(work)
          .where(
            and(
              scoped(work, entry),
              eq(work.externalId, item.externalId),
              inArray(work.kind, ["snapshot", "suggestion"]),
            ),
          );
        await project(tx, entry, "conversation", raw, effects, false);
      });
      await committed(deps, entry, effects);
      return { providerId: a.id, verified: true };
    }
    case "contactCreate":
    case "contactRestore": {
      if (!id || (a.kind === "contactRestore" && (a.contact !== id || result.archived !== false))) return unknown;
      const found = object(await api("/contacts/" + id));
      if (keyOf(found.id) !== id || found.archived === true || found.blocked === true) return unknown;
      if (
        a.kind === "contactCreate" &&
        (found.name !== a.name ||
          word(found.email, 320).toLowerCase() !== a.email.toLowerCase() ||
          found.role !== a.role ||
          (a.phone && found.phone !== a.phone))
      )
        return unknown;
      await refreshRecord(deps, entry, "contact", found, false);
      return { providerId: id, verified: true };
    }
    case "contactNote":
    case "companyNote": {
      if (!id) return unknown;
      const note = object(await api("/notes/" + id));
      const linked =
        a.kind === "contactNote"
          ? keyOf(object(note.contact).id) === a.contact
          : keyOf(object(note.company).id) === a.id;
      return {
        providerId: id,
        verified:
          keyOf(note.id) === id &&
          linked &&
          keyOf(object(note.author).id) === me.id &&
          plain(word(note.body, 75000)) === a.body,
      };
    }
    case "profileNoteDelete":
      return { providerId: id, verified: result.type === "note" && id === a.id && result.deleted === true };
    case "companyDelete":
      // Intercom acknowledges the deletion request before removing the record.
      return { providerId: id, verified: id === a.id && result.deleted === true };
    case "contactArchive":
    case "contactDelete":
    case "contactBlock":
    case "contactMerge": {
      const merge = a.kind === "contactMerge";
      if (
        merge
          ? id !== a.into
          : id !== a.contact ||
            result[a.kind === "contactBlock" ? "blocked" : a.kind === "contactArchive" ? "archived" : "deleted"] !==
              true
      )
        return unknown;
      if (merge) {
        const destination = await api("/contacts/" + a.into);
        if (keyOf(object(destination).id) !== a.into || object(destination).role !== "user") throw stale();
        await refreshRecord(deps, entry, "contact", destination, false);
      }
      await deps.db.transaction(async (tx) => {
        await verifyJob(tx, { ...entry, lease: null });
        await tombstone(tx, entry, "contact", a.contact, new Date());
      });
      await committed(deps, entry);
      if (merge) {
        const fresh = await api(itemPath(item.kind === "ticket" ? "ticket:" + item.externalId : item.externalId));
        const latest = subject(item.kind, fresh);
        if (latest.externalId !== item.externalId) throw stale();
        await refreshRecord(deps, entry, item.kind, fresh, false);
        return { providerId: id, verified: latest.contacts.includes(a.into) && !latest.contacts.includes(a.contact) };
      }
      return { providerId: id, verified: true };
    }
    case "companyLink":
      return {
        providerId: a.id,
        verified: id === a.id && (await companyIds(api, a.contact)).includes(a.id) !== a.remove,
      };
    case "companyCreate":
    case "companyEdit": {
      if (!id || (a.kind === "companyEdit" && id !== a.id)) return unknown;
      const co = object(await api("/companies/" + id));
      return {
        providerId: id,
        verified:
          keyOf(co.id) === id &&
          (a.kind !== "companyCreate" || co.company_id === a.key) &&
          co.name === a.name &&
          (!a.website || co.website === a.website) &&
          (!a.industry || co.industry === a.industry) &&
          (!a.size || co.size === a.size),
      };
    }
    case "typeCreate":
    case "typeEdit":
    case "fieldCreate":
    case "fieldEdit": {
      if (!id) return unknown;
      const typeId = a.kind === "typeCreate" ? id : a.typeId;
      const type = object(await api("/ticket_types/" + typeId));
      if (keyOf(type.id) !== typeId) return unknown;
      const field = a.kind === "fieldCreate" || a.kind === "fieldEdit";
      const row = field ? typeFields(type).find((v) => keyOf(v.id) === id) : type;
      if (!row || row.name !== a.name || (a.description !== undefined && (row.description ?? "") !== a.description))
        return unknown;
      if ("archive" in a && a.archive !== undefined && row.archived !== a.archive) return unknown;
      if (a.kind === "fieldEdit" && id !== a.id) return unknown;
      if (a.kind === "fieldCreate" && row.data_type !== a.dataType) return unknown;
      if (field && (row.required_to_create !== a.required || row.visible_to_contacts !== a.visible)) return unknown;
      if (a.kind === "typeCreate" && type.category !== a.category) return unknown;
      return { providerId: id, verified: field || id === typeId };
    }
  }
}
