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

let installed: Document | null = null;

/**
 * Marks with `data-keyed` the columns around a focus the browser would draw a ring on (`:focus-visible`: the keys, or a
 * text being written). An attribute and not `:has(:focus-visible)`: asked of the work area, that looks through the whole
 * page at every change in it. Installed once per document.
 */
export function markKeyedColumns() {
  if (typeof document === "undefined" || installed === document) return;
  installed = document;
  let keyed: Element[] = [];
  const mark = (focused: Element | null) => {
    const now: Element[] = [];
    if (focused?.matches(":focus-visible"))
      for (let col = focused.closest(ANY); col; col = col.parentElement?.closest(ANY) ?? null) now.push(col);
    for (const col of keyed) if (!now.includes(col)) col.removeAttribute("data-keyed");
    for (const col of now) col.setAttribute("data-keyed", "");
    keyed = now;
  };
  const target = (e: Event) => (e.target instanceof Element ? e.target : null);
  document.addEventListener("focusin", (e) => mark(target(e)), true);
  // Gone to nothing on this page (the window left too); to another control, its `focusin` says where.
  document.addEventListener("focusout", (e) => e.relatedTarget === null && mark(null), true);
  // A key can turn the ring on where the focus already is.
  document.addEventListener("keyup", () => mark(document.activeElement), true);
  mark(document.activeElement);
}
