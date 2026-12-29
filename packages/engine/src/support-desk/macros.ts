import type { Contact, Subject } from "./normalize";
import { type Api, keyOf, list, object, ProviderError, word } from "./provider";

export type MacroContext = { item: Subject; customer?: Contact; sender?: string };

/** Only plain text and approved fields. Never interpret markup, nested expressions,
 * or provider actions. An unfamiliar placeholder stays visible in the draft. */
export function expandMacro(text: string, { item, customer, sender }: MacroContext) {
  const values = new Map<string, unknown>([
    ["user.name", customer?.name],
    ["user.first_name", customer?.name.trim().split(/\s+/)[0]],
    ["user.email", customer?.email],
    ["user.phone", customer?.phone],
    ["user.user_id", customer?.external],
    ["admin.name", sender],
    ["admin.first_name", sender?.trim().split(/\s+/)[0]],
    ["conversation.id", item.externalId],
    ["conversation.title", item.title],
    ["ticket.id", item.ticket?.number],
    ["ticket.title", item.ticket && item.title],
  ]);
  for (const [k, v] of Object.entries(customer?.attributes ?? {})) values.set("user.custom_attributes." + k, v);
  for (const [k, v] of Object.entries(item.attributes)) values.set(item.kind + ".custom_attributes." + k, v);
  return text.replace(
    /\{\{\s*([\w.-]+)\s*(?:\|\s*fallback:\s*(?:"([^"{}]*)"|'([^'{}]*)'))?\s*\}\}/g,
    (token, name: string, fallback?: string, alternative?: string) => {
      const value = values.get(name);
      return value === undefined || value === null || value === "" ? (fallback ?? alternative ?? token) : String(value);
    },
  );
}

export async function macroPage(api: Api, teams: string[], term: string, after: string, signal?: AbortSignal) {
  // Intercom exposes cursors but no server-side text search. Follow opaque
  // cursors, never returned URLs. Bound the work of even an empty result.
  const seen = new Set<string>();
  const matches = new Map<string, { id: string; name: string; body: string; available: string[] }>();
  const query = term.trim().slice(0, 250).toLowerCase();
  let next = after;
  do {
    if (seen.has(next)) throw new ProviderError(502);
    seen.add(next);
    const path = "/macros?per_page=150" + (next ? "&starting_after=" + encodeURIComponent(next) : "");
    const raw = object(await api(path, { signal }));
    for (const row of list(raw.data ?? raw.macros)) {
      const id = keyOf(row.id);
      if (!id) continue;
      const available = Array.isArray(row.available_on)
        ? row.available_on.filter((x): x is string => typeof x === "string")
        : [];
      if (available.length && !available.includes("inbox")) continue;
      if (
        row.visible_to !== "everyone" &&
        !(
          row.visible_to === "specific_teams" &&
          Array.isArray(row.visible_to_team_ids) &&
          row.visible_to_team_ids.some((x) => teams.includes(String(x)))
        )
      )
        continue;
      const name = word(row.name),
        body = word(row.body_text, 20000);
      if (query && !(name + "\n" + body).toLowerCase().includes(query)) continue;
      matches.set(id, { id, name, body, available });
    }
    const cursor = object(raw.pages).next;
    next = word(object(cursor).starting_after, 4097);
    if (cursor && (!next || next.length > 4096 || seen.has(next))) throw new ProviderError(502);
  } while (next && seen.size < 6 && matches.size < 100);
  return { items: [...matches.values()], next: next || null };
}
