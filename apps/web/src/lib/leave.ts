/** The ghost of a panel that just closed, while it plays its exit; a panel opening in the same commit takes it away. */
let leaving: (() => void) | null = null;
/** What that ghost is a copy of. */
let leftFrom: readonly Element[] = [];

/** A list of fewer rows is copied whole. */
const FEW_ROWS = 8;

/** A list that scrolls, as it stands: which of its rows are out of sight, and where the first one in sight is. */
interface List {
  /** Which element of the panel it is. */
  at: number;
  /** Each row out of sight, and its height. */
  away: [number, number][];
  first: number;
  /** From the list's top edge. */
  top: number;
}

/**
 * Only the rows in sight go with the copy, each other one leaves its room: the browser styles and lays out all of a
 * copy anew, and the 700 elements a thread holds out of sight were most of it, for an exit of a fifth of a second.
 * Not in a grid or a table, whose columns are as wide as what every row holds.
 */
function listOf(el: HTMLElement): Omit<List, "at"> | null {
  if (el.scrollHeight <= el.clientHeight + 1 || !/^(block|flex|flow-root)$/.test(getComputedStyle(el).display))
    return null;
  const box = el.getBoundingClientRect();
  const away: [number, number][] = [];
  let first = -1;
  let top = 0;
  [...el.children].forEach((row, i) => {
    const r = row.getBoundingClientRect();
    if (r.bottom <= box.top || r.top >= box.bottom) away.push([i, r.height]);
    else if (first < 0) {
      first = i;
      top = r.top - box.top;
    }
  });
  return first < 0 || away.length === 0 ? null : { away, first, top };
}

/**
 * Plays an element's exit after React removed it: a lifeless copy (inert, no handlers) takes its place where it was
 * (`<body>` for a side pane, the dialog for one hanging inside it) with `data-leaving`, keeping where its lists were
 * scrolled, until the exit ends. Its CSS decides the exit: no `[data-leaving]` animation (reduced motion, a test's DOM
 * with no styles) and the copy goes at once. Call it from a layout effect's cleanup, while the element is still in the
 * page.
 */
export function leaveAnimated(nodes: (Element | null | undefined)[]) {
  const live = nodes.filter((n): n is HTMLElement => n instanceof HTMLElement && n.isConnected);
  if (live.length === 0) return;
  const copies = live.map((node) => {
    const scrolled: [number, number][] = [];
    const lists: List[] = [];
    node.querySelectorAll<HTMLElement>("*").forEach((el, i) => {
      if (el.scrollTop > 0) scrolled.push([i, el.scrollTop]);
      const list = el.childElementCount > FEW_ROWS && listOf(el);
      if (list) lists.push({ at: i, ...list });
    });
    const copy = node.cloneNode(true) as HTMLElement;
    copy.inert = true;
    copy.removeAttribute("id");
    copy.setAttribute("aria-hidden", "true");
    copy.dataset.leaving = "";
    for (const el of copy.querySelectorAll("[data-dirty], [id]")) {
      el.removeAttribute("id");
      el.removeAttribute("data-dirty");
    }
    const inside = [...copy.querySelectorAll<HTMLElement>("*")];
    for (const { at, away } of lists) {
      const gone = new Map(away);
      ([...(inside[at]?.children ?? [])] as HTMLElement[]).forEach((row, i) => {
        const height = gone.get(i);
        // One in sight at its own height from the start: a row the browser may skip (`content-visibility`) counts at a
        // placeholder's until it draws it, and Safari showed other messages as a thread left.
        if (height === undefined) row.style.setProperty("content-visibility", "visible");
        else {
          row.replaceChildren();
          Object.assign(row.style, { boxSizing: "border-box", height: `${height}px`, flexShrink: "0" });
        }
      });
    }
    (node.parentElement ?? document.body).append(copy);
    for (const [i, top] of scrolled) inside[i]?.scrollTo({ top });
    // Where the rows in sight stood: an emptied row whose margin came from what it held is a few pixels off.
    for (const { at, first, top } of lists) {
      const list = inside[at];
      const row = list?.children[first];
      if (!list || !row) continue;
      const off = row.getBoundingClientRect().top - list.getBoundingClientRect().top - top;
      if (Math.abs(off) > 0.5) list.scrollTop += off;
    }
    return copy;
  });
  const moving = copies.filter((c) => {
    const name = getComputedStyle(c).animationName;
    return name && name !== "none";
  });
  const done = () => {
    for (const c of copies) c.remove();
    if (leaving === done) leaving = null;
  };
  if (moving.length === 0) return done();
  leaving = done;
  leftFrom = live;
  // The longest exit is --dur-base (180ms); a hidden copy (a phone's scrim) never fires animationend.
  setTimeout(done, 400);
  queueMicrotask(() => {
    if (leaving === done) leaving = null;
  });
}

/**
 * A panel opening in the same commit another closed: the ghost goes and the new one skips its entrance. A ghost of
 * these very `nodes` is no other panel: React's StrictMode remounting it in development. It goes, and the panel keeps
 * its entrance.
 */
export function takeOverLeaving(nodes: (Element | null | undefined)[] = []): boolean {
  if (!leaving) return false;
  const self = nodes.some((n) => n && leftFrom.includes(n));
  leaving();
  return !self;
}

/** The rises a landing pane gives what comes into it (threads.css, `[data-landing]`), and their reduced-motion fade. */
const LANDING_RISES = new Set(["ac-msg-enter", "ac-fade-in"]);

/**
 * Ends a pane's landing (`data-landing`) once no rise it gave is still under way. Taking the attribute away cancels a
 * rise where it stands: a row that came in late (a thread's replies loading for a second) still waits out its delay
 * 6px down (`backwards`) and would snap up with every row above it. Rows that come in during the wait rise too, and the
 * landing ends after theirs. Returns what stops it (the pane closing).
 */
export function endLanding(pane: HTMLElement): () => void {
  let stopped = false;
  const end = () => {
    if (stopped) return;
    const rising =
      typeof pane.getAnimations === "function"
        ? pane
            .getAnimations({ subtree: true })
            .filter(
              (a) => a.playState === "running" && LANDING_RISES.has((a as Partial<CSSAnimation>).animationName ?? ""),
            )
        : [];
    if (rising.length === 0) {
      pane.removeAttribute("data-landing");
      return;
    }
    void Promise.allSettled(rising.map((a) => a.finished)).then(end);
  };
  end();
  return () => {
    stopped = true;
  };
}
