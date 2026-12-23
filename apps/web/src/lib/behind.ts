/**
 * What is behind a sheet, a side pane or the phone's menu: out of reach while it is open (`inert`). The browser hands
 * `inert` down to everything inside, so each change of it styles the whole page again. That waits for the frame that
 * shows the sheet, or its way out, to be drawn: meanwhile its scrim takes every touch and the focus is in it.
 */
const FRAME_MS = 50;

/** What a sheet that just closed still holds, and what it does once it lets go. */
let leaving: { held: HTMLElement[]; then: () => void; timer: ReturnType<typeof setTimeout> } | null = null;

/** Whether the last thing pressed was a key: who closes a sheet with one goes on typing, and none may be lost. */
let byKey = false;
let watched: Window | null = null;
/** On the window and from the start, before whoever closes a sheet with Escape: React commits between two listeners. */
function watchPresses() {
  if (watched === window) return;
  watched = window;
  const pressed = (e: Event) => {
    byKey = e.type === "keydown";
  };
  window.addEventListener("keydown", pressed, true);
  window.addEventListener("pointerdown", pressed, true);
}
if (typeof window !== "undefined") watchPresses();
/** While a sheet that closed still holds its page: what a test waits for before it looks at the focus. */
export const pageComesBack = () => (leaving ? new Promise<void>((done) => setTimeout(done, FRAME_MS + 10)) : null);

const free = (els: Iterable<HTMLElement>) => {
  for (const el of els) el.inert = false;
};

function letGo() {
  const last = leaving;
  if (!last) return;
  leaving = null;
  clearTimeout(last.timer);
  free(last.held);
  last.then();
}

/**
 * Puts what `behind` finds out of reach of `sheet`, a moment from now. Asked then: another sheet's are out of reach
 * already, and stay its own. Taking the place of a sheet that closes in the same commit, it takes over what that one
 * held, never let go of in between.
 *
 * Returns what gives it back as the sheet closes, `then` run once it is in reach (the focus can only go back there
 * then). `now`: at once, for a page that changes in this same commit and is styled anew anyway. At once too when a key
 * closed it.
 */
export function putBehind(sheet: Element, behind: () => HTMLElement[], after = FRAME_MS) {
  let held: HTMLElement[] = [];
  const last = leaving;
  if (last) {
    leaving = null;
    clearTimeout(last.timer);
    held = last.held.filter((el) => el.isConnected && !el.contains(sheet));
    free(last.held.filter((el) => !held.includes(el)));
    last.then();
  }
  watchPresses();
  // What opens over the page meanwhile (a dialog, a menu) is over the sheet, not behind it.
  const here = new Set(document.body.children);
  const soon = setTimeout(() => {
    const more = behind().filter((el) => el.parentElement !== document.body || here.has(el));
    for (const el of more) el.inert = true;
    held = [...held, ...more];
  }, after);
  return (then: () => void, now = false) => {
    clearTimeout(soon);
    letGo();
    leaving = { held, then, timer: setTimeout(letGo, FRAME_MS) };
    if (now || byKey || held.length === 0) letGo();
  };
}
