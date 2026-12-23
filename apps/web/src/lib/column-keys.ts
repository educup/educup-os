/**
 * The columns that scroll on their own, as layout.css lists them: each shows its thumb only while the pointer is on it
 * or the keyboard moves through it, and what scrolls inside it does as it does (test/scrollbars-css.test.ts holds the
 * two lists together).
 */
export const SCROLL_COLUMNS = [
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

let tracked: Document | null = null;

/**
 * Marks the columns the keyboard is in (`data-keys`: what has the focus there shows it), for what scrolls inside them.
 * CSS alone can ask a column that (`:focus-within:has(:focus-visible)`, as each does for its own thumb), but asked for
 * what it holds, every Tab restyled the page twice: between one control and the next the focus is nowhere. The mark
 * changes only as the keyboard enters a column or leaves it. Installed once per document.
 */
export function trackColumnKeys() {
  if (typeof document === "undefined" || tracked === document) return;
  tracked = document;
  const columns = SCROLL_COLUMNS.join(", ");
  let marked: Element[] = [];
  const sync = () => {
    const at = document.activeElement;
    const next: Element[] = [];
    if (at?.matches(":focus-visible"))
      for (let c = at.parentElement?.closest(columns); c; c = c.parentElement?.closest(columns)) next.push(c);
    for (const c of marked) if (!next.includes(c)) c.removeAttribute("data-keys");
    for (const c of next) if (!marked.includes(c)) c.setAttribute("data-keys", "");
    marked = next;
  };
  document.addEventListener("focusin", sync, true);
  // Out of the window or to nowhere. On its way to another control, `focusin` says where.
  document.addEventListener("focusout", (e) => !e.relatedTarget && queueMicrotask(sync), true);
  // What had the focus may go with what was pressed, with no word of it.
  for (const press of ["keyup", "click"]) document.addEventListener(press, () => requestAnimationFrame(sync), true);
  sync();
}
