/**
 * Stylesheets that come before anything needs them. One more in the page, whatever it says, has the browser style all
 * of it again: with a long diff open, a quarter of a second on a slow computer for the four that dialogs bring while the
 * workspace is idle. Those are downloaded and kept off (`media`), which styles nothing, and turned on as what they are
 * for is first drawn, when the page is styled anyway.
 *
 * Every other part of the app that comes with one of them turns it on: `__agentesStyles` hears of each part's
 * stylesheets from the bundler's own loader (vite-quiet-styles.ts), which finds the link there and adds no other.
 *
 * Nor does that loader add one again for a file that didn't load (no connection for a moment): the part asked for once
 * more would come without its styles, for as long as the page is open. It comes again from here, and the part waits.
 */
const OFF = "not all";
/** Stylesheets some part came with, and the links of those still kept off. */
const known = new Set<string>();
const off = new Map<string, HTMLLinkElement>();
/** Stylesheets that didn't load, and those asked for again since, until each is here or fails once more. */
const failed = new Set<string>();
const again = new Map<string, Promise<void>>();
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

/** A new link in the failed one's place: the order of the stylesheets decides between their rules. */
function comeAgain(href: string): Promise<void> {
  const broken = linkOf(href);
  if (!broken) return Promise.resolve();
  const link = broken.cloneNode() as HTMLLinkElement;
  // Never copied with the other attributes.
  link.nonce = broken.nonce;
  if (off.has(href)) off.set(href, link);
  const here = new Promise<void>((ok, fail) => {
    link.addEventListener("load", () => ok());
    link.addEventListener("error", () => {
      failed.add(href);
      fail(new Error(`Unable to load ${href}`));
    });
  });
  const settled = () => void again.delete(href);
  here.then(settled, settled);
  again.set(href, here);
  broken.replaceWith(link);
  return here;
}

/**
 * Hears of the stylesheets of a part, right after their links are in the page. What it answers, if anything, is what
 * the part still waits for: those that failed before, on their way again.
 */
export function stylesAsked(hrefs: readonly string[]): Promise<unknown> | undefined {
  for (const href of hrefs) {
    quiet?.push(href);
    if (known.has(href)) continue;
    known.add(href);
    const link = linkOf(href);
    // One already loaded (`sheet`) is the page's own.
    if (!link || link.sheet) continue;
    link.addEventListener("error", () => failed.add(href));
    if (!quiet) continue;
    link.media = OFF;
    off.set(href, link);
  }
  const waits = hrefs.flatMap((href) => (failed.delete(href) ? [comeAgain(href)] : (again.get(href) ?? [])));
  if (!quiet) turnOn(hrefs);
  return waits.length > 0 ? Promise.all(waits) : undefined;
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
