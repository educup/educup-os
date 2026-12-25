/**
 * Checks whether an element is outside any React `<Activity mode="hidden">` subtree without forcing layout.
 * React hides inactive Activity trees by setting inline `display: none !important` on their root DOM nodes.
 */
export function isVisibleInActivity(el: HTMLElement): boolean {
  for (let cur: HTMLElement | null = el; cur; cur = cur.parentElement) {
    if (cur.style.display === "none") return false;
  }
  return true;
}

/** Queries the first matching element that is not inside a hidden `<Activity>` pane (zero forced layout). */
export function queryVisible<T extends HTMLElement = HTMLElement>(
  selector: string,
  root: ParentNode = document,
): T | null {
  for (const el of root.querySelectorAll<T>(selector)) {
    if (isVisibleInActivity(el)) return el;
  }
  return null;
}

/**
 * A ref for what a conversation puts on the work's sheet, its page (loading too) and its right column: marks the one on
 * screen (`data-shown`) for the styles, which can't tell it from one a kept conversation left hidden in the page. React
 * takes a ref off what it hides, and gives it back before that one paints again.
 */
export function markShown(el: HTMLElement | null) {
  if (!el) return;
  el.dataset.shown = "";
  return () => {
    delete el.dataset.shown;
  };
}
