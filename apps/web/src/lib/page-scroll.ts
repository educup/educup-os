/**
 * The page column starts at the top on a new path. Without this the router hands the column's scroll on to the
 * next page: it carries over every scrolled element it isn't told to reset, keyed by the element's place in the DOM,
 * and every page's `main` sits in the same place. A change of search alone (`?open=`, a dialog over a list) keeps
 * the scroll, and Back and Forward still put a page back where it was. Where a page's columns scroll on their own
 * (`.page-split`), its last one, what the list or nav opened, starts at the top too: another settings section. Each
 * such column carries a `data-scroll-restoration-id`, so the router keys its scroll by that name and never hands it to
 * another page's scroller that happens to sit at the same place in the DOM.
 * `selectors` goes to the router's `scrollToTopSelectors`, `track` to its `onBeforeLoad` event.
 */
import { queryVisible } from "@/lib/activity-dom";

/**
 * For a column that stays as pages change (the sidebar's list): the router leaves its scroll alone. Otherwise it notes
 * where the column was as a page is left and puts it back there once the next one is drawn, over whatever moved it
 * meanwhile: the list going to the open page's row, or the person. The router finds an element by this name in a CSS
 * selector, where `\n` reads as `n`: a name it can write down and never find, the one way it has to skip an element.
 */
export const OWN_SCROLL = { "data-scroll-restoration-id": "\\none" } as const;

export function pageScrollReset() {
  let pathChanged = true;
  return {
    selectors: [
      () => (pathChanged ? queryVisible("main.shell__main") : null),
      () => (pathChanged ? queryVisible("div.onb") : null),
      () => (pathChanged ? queryVisible("main.shell__main .page-split > :last-child") : null),
    ],
    track: (e: { pathChanged: boolean }) => {
      pathChanged = e.pathChanged;
    },
  };
}
