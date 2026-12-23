/**
 * How lists are sorted. `localeCompare` makes the browser look its rules up at each comparison (and load them at the
 * first), which a list sorted at every draw pays in milliseconds.
 */

/**
 * Two moments as the server writes them (ISO, UTC), the earliest first: their characters are already in order. Also a
 * date alone, and "" for none, before any.
 */
export const byMoment = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const collators = new Map<string, Intl.Collator>();

/** `a.localeCompare(b, locale, options)`, its rules looked up once: the order of names in a language. */
export function nameOrder(locale?: string, options?: Intl.CollatorOptions): (a: string, b: string) => number {
  const key = `${locale ?? ""}|${options ? JSON.stringify(options) : ""}`;
  let collator = collators.get(key);
  if (!collator) {
    collator = new Intl.Collator(locale, options);
    collators.set(key, collator);
  }
  return collator.compare;
}
