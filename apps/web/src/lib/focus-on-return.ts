/** The focus leaving this soon before the page does was taken by the leaving itself. */
const LEAVING_MS = 1_000;

/**
 * Gives the focus back when the browser brings the page back whole (Back from another site, its back/forward cache): it
 * takes the focus away as it puts the page aside, so what was being written, or a dialog's button, would no longer hear
 * the keys. Not on a touch screen, where it would raise the keyboard. Returns the stop.
 */
export function keepFocusOnReturn(win: Window = window): () => void {
  const doc = win.document;
  let left: { el: HTMLElement; at: number } | null = null;
  let had: HTMLElement | null = null;
  const nowhere = () => doc.activeElement === null || doc.activeElement === doc.body;
  const out = (e: FocusEvent) => {
    left = e.relatedTarget === null && e.target instanceof HTMLElement ? { el: e.target, at: Date.now() } : null;
  };
  const hide = () => {
    if (!nowhere()) had = doc.activeElement as HTMLElement;
    else had = left && Date.now() - left.at < LEAVING_MS ? left.el : null;
  };
  const show = (e: PageTransitionEvent) => {
    const el = had;
    had = null;
    if (!e.persisted || !el?.isConnected || !nowhere()) return;
    if (win.matchMedia("(pointer: coarse)").matches) return;
    el.focus({ preventScroll: true });
  };
  doc.addEventListener("focusout", out, true);
  win.addEventListener("pagehide", hide);
  win.addEventListener("pageshow", show);
  return () => {
    doc.removeEventListener("focusout", out, true);
    win.removeEventListener("pagehide", hide);
    win.removeEventListener("pageshow", show);
  };
}
