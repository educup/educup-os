import { hasRight } from "@agenteschat/ui/support-access";
import { z } from "zod";
import { activeSubject } from "./detail";
import { companyIds } from "./managed-review";
import { authorizeCase, id, missing, parse, type SupportDeps, stale, type Target } from "./policy";
import { noteDetails } from "./profile-note";
import { epoch, keyOf, list, object, ProviderError, word } from "./provider";

const limit = 12;
const fields = z.object({
  contact: id,
  company: id.optional(),
  kind: z.enum(["notes", "merges"]),
  after: z.string().min(1).max(2048).optional(),
});
const pageNumber = z.coerce.number().int().min(1).max(100000);

// A contact may belong to more than one business. A case grants no access to
// unrelated profiles, even when the provider accepts an arbitrary company ID.
export async function profileActivity(deps: SupportDeps, s: Target, input: unknown, signal?: AbortSignal) {
  const { contact, company, kind, after } = parse(fields, input);
  const before = await authorizeCase(deps.db, s, "contacts");
  const { installation, settings, policy } = before;
  const merge = kind === "merges";
  if (
    !settings.includeContacts ||
    (merge && (company || !hasRight(policy, "mergeContacts"))) ||
    (!merge && !settings.fields.includes("notes")) ||
    (company &&
      (!settings.fields.includes("companies") ||
        !policy.grants.includes("note") ||
        !(
          hasRight(policy, "manageCompanies") ||
          hasRight(policy, "writeProfileNotes") ||
          hasRight(policy, "deleteProfileNotes")
        )))
  )
    throw missing();
  const { api, result, access } = await activeSubject(deps, s, 1, signal);
  if (access.installation.revision !== installation.revision) throw stale();
  if (!result.contacts.includes(contact)) throw missing();
  if (company && !(await companyIds(api, contact, signal)).includes(company)) throw missing();

  const page = merge ? 1 : parse(pageNumber, after ?? "1");
  const params = new URLSearchParams({ order: "desc", per_page: String(limit) });
  if (merge) {
    if (after) params.set("cursor", after);
  } else params.set("page", String(page));
  const base = company ? "/companies/" + company : "/contacts/" + contact;
  const raw = object(await api(base + (merge ? "/merge_histories?" : "/notes?") + params, { signal }));
  if (!Array.isArray(raw.data) || raw.data.length > limit) throw new ProviderError(502);
  const items = list(raw.data).map((v) => {
    if (!merge) return noteDetails(v, contact, company);
    const id = keyOf(v.source_contact_id);
    const at = epoch(v.merged_at);
    const role = v.source_contact_role;
    if (!id || !at || (role !== "lead" && role !== "user")) throw new ProviderError(502);
    return { id, at, role };
  });
  const pages = object(raw.pages);
  const hasNext = merge
    ? raw.has_more === true
    : !!pages.next || (typeof pages.total_pages === "number" && pages.total_pages > page);
  const next = hasNext ? (merge ? word(raw.next_cursor, 2049) : String(page + 1)) : null;
  if (hasNext && (!next || next === after || next.length > 2048 || !items.length)) throw new ProviderError(502);
  if ((await authorizeCase(deps.db, s, "contacts")).installation.revision !== installation.revision) throw stale();
  return { items, next };
}
