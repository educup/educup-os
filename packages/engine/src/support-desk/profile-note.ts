import { epoch, keyOf, object, ProviderError, word } from "./provider";
import { plain } from "./writing";

export function noteDetails(v: Record<string, unknown>, contact: string, company?: string) {
  const id = keyOf(v.id);
  const at = epoch(v.created_at);
  const target = company ? v.company : v.contact;
  if (
    !id ||
    !at ||
    v.type !== "note" ||
    keyOf(object(target).id) !== (company ?? contact) ||
    typeof v.body !== "string"
  )
    throw new ProviderError(502);
  const rendered = plain(word(v.body, 75000).replace(/<\/(?:p|div|li)>/gi, "\n"));
  return {
    id,
    at,
    author: word(object(v.author).name),
    body: rendered.slice(0, 8000),
    ...(v.body.length > 75000 || rendered.length > 8000 ? { truncated: true } : {}),
  };
}
