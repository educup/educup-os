/** What names an item in the server's lists: a message, a DM's row, a person, an agent's status. */
const NAMES = ["id", "channelId", "userId", "agentId", "messageId"] as const;

type Item = Record<string, unknown>;

/** The name an item goes by in its list, with the field that says it; undefined for a value or an item with none. */
function nameOf(item: unknown): string | undefined {
  if (typeof item !== "object" || item === null) return undefined;
  for (const field of NAMES) {
    const name = (item as Item)[field];
    if (typeof name === "string") return `${field}:${name}`;
  }
  return undefined;
}

const isPlainArray = (value: unknown): value is unknown[] =>
  Array.isArray(value) && value.length === Object.keys(value).length;

/** An object as JSON makes it (or one with no prototype): anything else (a Map, a Date, a class) is taken whole. */
function isPlainObject(value: unknown): value is Item {
  if (Object.prototype.toString.call(value) !== "[object Object]") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

/**
 * `next` with every part of `was` that is equal to it kept as the same object, so what draws from an unchanged part
 * isn't drawn again: the query client's `structuralSharing`. TanStack's own (`replaceEqualDeep`) compares lists by
 * position, so a list that moved by one (the latest 100 messages after a new one, DMs by their last message) came back
 * all new. Here an item is compared with the one of the same name (`NAMES`) wherever it was. A name only says where to
 * look: an old object is kept when all it holds is equal, never by its name alone.
 */
export function shareEqual(was: unknown, next: unknown, depth = 0): unknown {
  if (was === next) return was;
  // As deep as TanStack goes: past it, a loop.
  if (depth > 500) return next;
  if (isPlainArray(was) && isPlainArray(next)) return shareList(was, next, depth);
  if (!isPlainObject(was) || !isPlainObject(next)) return next;
  const fields = Object.keys(next);
  const copy: Item = {};
  let same = fields.length === Object.keys(was).length;
  for (const field of fields) {
    const value = shareEqual(was[field], next[field], depth + 1);
    copy[field] = value;
    if (same && !(value === was[field] && Object.hasOwn(was, field))) same = false;
  }
  return same ? was : copy;
}

function shareList(was: unknown[], next: unknown[], depth: number): unknown[] {
  let same = was.length === next.length;
  // Made only for a list where something moved.
  let byName: Map<string, unknown> | undefined;
  const copy = next.map((item, i) => {
    // The very same item, as in a list patched in one place: nothing in it to name or compare.
    if (item === was[i]) return item;
    const name = nameOf(item);
    let old = was[i];
    if (name !== undefined && nameOf(old) !== name) {
      byName ??= new Map(was.map((x) => [nameOf(x) ?? "", x]));
      old = byName.get(name);
    }
    const value = shareEqual(old, item, depth + 1);
    if (same && value !== was[i]) same = false;
    return value;
  });
  return same ? was : copy;
}
