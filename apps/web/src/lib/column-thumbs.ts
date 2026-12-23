/**
 * The columns that scroll on their own (layout.css): each shows its thumb, and the thumbs of what scrolls inside it,
 * only while the pointer is on it or the keyboard is in it.
 */
export const COLUMNS = [
  ".sidebar__scroll",
  ".shell__main",
  ".shell__main .page-split > *",
  ".issues-col > .issues-col__cards",
  ".side-col__scroll",
  ".thread-panel__page",
  ".wiki-nav",
  ".wiki__center",
  ".cal-side",
  ".cal-agenda",
  ".cal-week__scroll",
  ".onb",
];
const ANY = COLUMNS.join(", ");

/** The columns around an element, the nearest first. */
function around(el: Element | null | undefined): Element[] {
  const out: Element[] = [];
  for (let col = el?.closest(ANY); col; col = col.parentElement?.closest(ANY)) out.push(col);
  return out;
}

let installed: Document | null = null;

/**
 * Marks with `data-awake` the columns under the pointer and the ones around a focus the browser would draw a ring on
 * (`:focus-visible`: the keys, or a text being written). An attribute, not `:hover` nor `:has(:focus-visible)`: what a
 * rule names after one of those, a browser looks for in the whole of any box whose own state a rule reads, for every
 * such rule of the app together, so each crossing of the work area restyled every message in it. Installed once per
 * document.
 */
export function wakeColumns() {
  if (typeof document === "undefined" || installed === document) return;
  installed = document;
  let under: Element[] = [];
  let keyed: Element[] = [];
  let awake = new Set<Element>();
  const mark = () => {
    const now = new Set([...under, ...keyed]);
    for (const col of awake) if (!now.has(col)) col.removeAttribute("data-awake");
    for (const col of now) if (!awake.has(col)) col.setAttribute("data-awake", "");
    awake = now;
  };
  const element = (e: Event) => (e.target instanceof Element ? e.target : null);
  const point = (el: Element | null) => {
    const nearest = el?.closest(ANY) ?? undefined;
    if (nearest === under[0]) return;
    under = around(nearest);
    mark();
  };
  const focus = (el: Element | null) => {
    const was = keyed;
    keyed = el?.matches(":focus-visible") ? around(el) : [];
    if (was[0] !== keyed[0]) mark();
  };
  document.addEventListener("pointerover", (e) => point(element(e)), true);
  // Off the page: to another element, its `pointerover` says where.
  document.addEventListener("pointerout", (e) => e.relatedTarget === null && point(null), true);
  document.addEventListener("focusin", (e) => focus(element(e)), true);
  document.addEventListener("focusout", (e) => e.relatedTarget === null && focus(null), true);
  // A key can turn the ring on where the focus already is.
  document.addEventListener("keyup", () => focus(document.activeElement), true);
  focus(document.activeElement);
}
