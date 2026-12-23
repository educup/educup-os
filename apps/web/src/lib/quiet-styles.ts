/**
 * Stylesheets that come before anything needs them. One more in the page, whatever it says, has the browser style all
 * of it again: with a long diff open, a quarter of a second on a slow computer for the four that dialogs bring while the
 * workspace is idle. Those are downloaded and kept off (`media`), which styles nothing, and turned on as what they are
 * for is first drawn, when the page is styled anyway.
 *
 * Every other part of the app that comes with one of them turns it on: `__agentesStyles` hears of each part's
 * stylesheets from the bundler's own loader (vite-quiet-styles.ts), which finds the link there and adds no other.
 */
const OFF = "not all";
/** Stylesheets some part came with, and the links of those still kept off. */
const known = new Set<string>();
const off = new Map<string, HTMLLinkElement>();
/** What is being loaded quietly now; null: anything else. */
let quiet: string[] | null = null;

const linkOf = (href: string) =>
  [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].find((link) => link.href === href);

function turnOn(hrefs: Iterable<string>) {
  for (const href of hrefs) {
    off.get(href)?.removeAttribute("media");
    off.delete(href);
  }
}

/** Hears of the stylesheets of a part, right after their links are in the page. */
export function stylesAsked(hrefs: readonly string[]) {
  if (!quiet) {
    turnOn(hrefs);
    for (const href of hrefs) known.add(href);
    return;
  }
  for (const href of hrefs) {
    quiet.push(href);
    if (known.has(href)) continue;
    known.add(href);
    const link = linkOf(href);
    // One already loaded (`sheet`) is the page's own.
    if (!link || link.sheet) continue;
    link.media = OFF;
    off.set(href, link);
  }
}

if (typeof window !== "undefined") window.__agentesStyles = stylesAsked;

/** Runs `load`, whose stylesheets are kept off until `show` (called as what they are for is drawn). */
export function quietly<T>(load: () => T): { asked: T; show: () => void } {
  const mine: string[] = [];
  const before = quiet;
  quiet = mine;
  try {
    return { asked: load(), show: () => turnOn(mine) };
  } finally {
    quiet = before;
  }
}
