import { keys, type Me } from "@agenteschat/client";
import { OPEN_LAYER } from "@agenteschat/ui";
import type { QueryClient } from "@tanstack/react-query";
import { inDesktopApp } from "./desktop";
import { conversationOfPath } from "./start";
import { STORAGE_KEYS, sessionStore, storage } from "./storage";

/**
 * The conversation this browser showed last, kept as it was drawn: opening it again shows that picture at once, before
 * any of the app's code runs, and the app draws the same conversation under it from its saved snapshot, then takes its
 * place. index.html's inline script shows it (`shows` below says when), this file keeps it and takes it away.
 *
 * It is a person's messages, so it goes whenever the snapshot does (`snapshotStore.remove`: a sign-out, a session that
 * ended, another account), in the same instant: it is in localStorage, which also has it whole before a closing page is
 * gone, where a database may not. It shows only while `keptOwner` names whose it is: only the server's own answer
 * writes that key, so a tab still open as someone who left can't bring their picture back. And it is used once: the
 * page that shows it takes it out of the storage, and one in sight keeps none.
 */
export interface KeptScreen {
  owner: string;
  savedAt: number;
  path: string;
  /** The build's opening files: another build's styles would draw it differently. */
  build: string;
  width: number;
  height: number;
  theme: string;
  lang: string;
  /** What the app sets on <html> that its styles read. */
  textSize: string | null;
  style: string;
  html: string;
}

/** What index.html's script leaves for the app: the build it is, and the picture while it shows. */
declare global {
  interface Window {
    __agentesOpening?: string;
    __agentesKept?: { owner: string; path: string; page: Document; saved: KeptScreen; drop: () => void };
  }
}

/** A larger picture isn't worth its room in the browser's storage, nor reading it at every opening. */
const MAX_CHARS = 1_000_000;
/** The picture never stays longer than this: whatever the app has by then shows. */
export const KEPT_MAX_MS = 8_000;
/**
 * The app has the conversation: how much longer the picture may wait for the page's small reads. Short: the rest of the
 * conversation's rows are drawn next (`Timeline`), and a slow computer would hold the picture until they are.
 */
export const KEPT_SETTLE_MS = 500;

const LIST = ".channel__messages";
/** The conversation on screen, never one of the panes kept behind it. */
const shownList = (root: ParentNode) =>
  [...root.querySelectorAll<HTMLElement>(LIST)].find(
    (el) => el.closest<HTMLElement>("[aria-hidden]") === null && shown(el),
  );
function shown(el: HTMLElement) {
  for (let at: HTMLElement | null = el; at; at = at.parentElement) if (at.style.display === "none") return false;
  return true;
}

/**
 * The page as a picture to keep, or null when opening it again would not look the same: another page than a
 * conversation, one not at its end (it opens there), something open over it, or a player or a frame in sight.
 */
export function captureScreen(root: HTMLElement, owner: string, build: string): KeptScreen | null {
  const { pathname, search, hash } = window.location;
  if (!conversationOfPath(pathname) || search || hash) return null;
  const list = shownList(root);
  if (!list || list.scrollHeight - list.scrollTop - list.clientHeight > 2) return null;
  if (document.querySelector(`${OPEN_LAYER}, .thread-panel`) || root.querySelector("[aria-busy='true']")) return null;

  const copy = root.cloneNode(true) as HTMLElement;
  // What the copy doesn't carry: pixels, typed words and scrolls, read from the page by the same order.
  const pairs = (selector: string) => {
    const copies = copy.querySelectorAll<HTMLElement>(selector);
    return [...root.querySelectorAll<HTMLElement>(selector)].map((el, i) => [el, copies[i] as HTMLElement] as const);
  };
  const box = list.getBoundingClientRect();
  const rows = pairs(`${LIST} article[data-message-id]`).filter(([row]) => list.contains(row));
  // The end shows, so only what is on screen and one screen above it matter; the rest is its height.
  const above = rows.filter(([row]) => row.getBoundingClientRect().bottom < box.top - box.height);
  const next = rows[above.length]?.[0].getBoundingClientRect().top ?? box.top;
  const typed = pairs("textarea");
  const drawn = pairs("canvas");
  const scrolled = pairs(".sidebar__scroll");
  const panes = pairs(".shell__pages > *").filter(([pane]) => pane.style.display === "none");
  for (const [el, twin] of scrolled) twin.dataset.keptScroll = String(el.scrollTop);
  for (const [el, twin] of pairs(LIST)) if (el === list) twin.dataset.keptScroll = String(list.scrollTop);
  for (const [el, twin] of typed) twin.textContent = (el as HTMLTextAreaElement).value;
  for (const [, twin] of panes) twin.remove();
  // Room for the rows left out, before the first one kept: index.html gives it the height that puts that row back at
  // this place of the list, to the fraction of a pixel.
  const kept = rows[above.length]?.[1];
  if (above.length > 0 && kept) {
    const space = document.createElement("div");
    space.style.flex = "none";
    space.dataset.keptTop = String(next - box.top + list.scrollTop);
    kept.before(space);
  }
  for (const [, twin] of above) twin.remove();
  if (copy.querySelector("iframe, video, audio, object, embed, input[type='password']")) return null;
  for (const [el, twin] of drawn) {
    if (!copy.contains(twin)) continue;
    try {
      twin.dataset.keptPixels = (el as HTMLCanvasElement).toDataURL();
    } catch {
      return null;
    }
  }
  // A field's value is written in the page as it was typed.
  for (const input of copy.querySelectorAll("input")) input.removeAttribute("value");
  const html = copy.innerHTML;
  if (html.length > MAX_CHARS) return null;
  const { documentElement } = document;
  return {
    owner,
    savedAt: Date.now(),
    path: pathname,
    build,
    width: window.innerWidth,
    height: window.innerHeight,
    theme: documentElement.dataset.theme ?? "",
    lang: documentElement.lang,
    textSize: documentElement.dataset.textSize ?? null,
    style: documentElement.getAttribute("style") ?? "",
    html,
  };
}

/**
 * Keeps the conversation's picture as the page goes out of sight. In browsers only: the desktop app's window has a
 * cover of its own until the site's first screen (apps/desktop cover.rs), and its saves live on the app's side.
 */
export function keepScreen(queryClient: QueryClient, root: HTMLElement) {
  const build = window.__agentesOpening;
  if (!build || inDesktopApp()) return;
  const me = () => queryClient.getQueryData<Me | null>(keys.me)?.user ?? null;
  queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    const [scope, , part] = event.query.queryKey;
    // Only the server says who is signed in: never the saved snapshot, nor what the app writes itself.
    if (scope === "me" && !event.action.manual) {
      const user = me();
      if (user && !user.deletion) storage.set(STORAGE_KEYS.keptOwner, user.id);
      else storage.remove(STORAGE_KEYS.keptOwner);
    }
    // A message deleted while the page is out of sight is in the picture still.
    if (scope === "org" && part === "message-deletions") storage.remove(STORAGE_KEYS.keptScreen);
  });
  let keptAt = 0;
  const keep = () => {
    const user = me();
    if (!user || user.deletion || storage.get(STORAGE_KEYS.keptOwner) !== user.id) return;
    if (sessionStore.get(STORAGE_KEYS.accountMoved)) return;
    // Leaving says so twice (`pagehide`, then `visibilitychange`).
    if (performance.now() - keptAt < 1_000 && keptAt) return;
    keptAt = performance.now();
    // Left before the app took the picture's place: that one is still the last screen.
    const showing = window.__agentesKept?.owner === user.id ? window.__agentesKept.saved : null;
    const screen = showing ?? captureScreen(root, user.id, build);
    storage.remove(STORAGE_KEYS.keptScreen);
    if (screen) storage.set(STORAGE_KEYS.keptScreen, JSON.stringify(screen));
  };
  window.addEventListener("pagehide", keep);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") return keep();
    // Back in sight: what changes from now on isn't in it.
    keptAt = 0;
    storage.remove(STORAGE_KEYS.keptScreen);
  });
}

/**
 * Takes the picture away once the app shows that conversation's messages under it and has nothing left to read (what a
 * late answer adds, a button or a mark, would otherwise go and come back), and at once when the person does anything:
 * the page under it is the one that answers. At once too when it is no longer what this page shows: another person's
 * (`owner`, once known), another address, or too long a wait.
 */
export function replaceKeptScreen(queryClient: QueryClient, root: HTMLElement) {
  const kept = window.__agentesKept;
  if (!kept) return;
  const started = performance.now();
  let readyAt = 0;
  let quiet = 0;
  let touched = false;
  const touch = () => {
    touched = true;
  };
  const doing = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"] as const;
  for (const type of doing) window.addEventListener(type, touch, { capture: true, passive: true });
  const drop = () => {
    for (const type of doing) window.removeEventListener(type, touch, { capture: true });
    // The app brings the open channel into the sidebar's sight: the list stays where the picture had it.
    const was = kept.page.querySelector(".sidebar__scroll");
    const now = root.querySelector(".sidebar__scroll");
    if (was && now && !touched && kept.path === window.location.pathname) now.scrollTop = was.scrollTop;
    kept.drop();
  };
  const look = () => {
    if (window.__agentesKept !== kept) return drop();
    const now = performance.now();
    const state = queryClient.getQueryState<Me | null>(keys.me);
    const someoneElse = state?.status === "success" && state.data?.user.id !== kept.owner;
    if (someoneElse || window.location.pathname !== kept.path || now - started > KEPT_MAX_MS) return drop();
    if (shownList(root)?.querySelector("article[data-message-id]")) {
      readyAt ||= now;
      quiet = queryClient.isFetching() === 0 ? quiet + 1 : 0;
      // Two frames: what draws itself once it is on the page (faces, skies) has.
      if (touched || quiet > 2 || now - readyAt > KEPT_SETTLE_MS) return drop();
    }
    requestAnimationFrame(look);
  };
  look();
}
