import { useState } from "react";
import { flushSync } from "react-dom";

/** How far from the list's edges a row is completed ahead of the scroll: about one screen of it. */
const AHEAD = "700px 0px";
/** The rows completed around the one the pointer or the focus is on, so the next one is ready before it is reached. */
const AROUND = 2;

interface Waiting {
  el: Element;
  show: () => void;
  /** It is completed as it scrolls near; else only as the pointer or the focus reaches it. */
  scrolls: boolean;
}

/**
 * Which rows of the sidebar are drawn whole. A workspace has more rows than its window shows, and each whole one holds
 * a face, a presence, a menu and their hooks. So a row out of sight draws what it says alone (its name, its last
 * message) until it comes near, and a channel's buttons, unseen until the row is hovered or focused, come as the
 * pointer or the focus does. One observer and one listener for the whole list; a row drawn whole stays so.
 */
export function createReach() {
  const whole = new Set<string>();
  const waiting = new Map<string, Waiting>();
  const keyOf = new WeakMap<Element, string>();
  let root: HTMLElement | null = null;
  let observer: IntersectionObserver | null = null;
  let last: Element | null = null;

  const show = (key: string) => {
    whole.add(key);
    const row = waiting.get(key);
    if (!row) return;
    waiting.delete(key);
    observer?.unobserve(row.el);
    row.show();
  };
  return {
    isWhole: (key: string) => whole.has(key),
    show,
    /** The row's element while it isn't whole (a ref: what it answers lets go of it). */
    wait(key: string, row: Waiting) {
      waiting.set(key, row);
      keyOf.set(row.el, key);
      if (row.scrolls) observer?.observe(row.el);
      return () => {
        observer?.unobserve(row.el);
        if (waiting.get(key)?.el === row.el) waiting.delete(key);
      };
    },
    /** The list is on screen: from here on rows are completed as they scroll near. */
    start(list: HTMLElement) {
      root = list;
      if (typeof IntersectionObserver === "undefined") return () => {};
      const io = new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            const key = e.isIntersecting ? keyOf.get(e.target) : undefined;
            if (key) show(key);
          }
        },
        { root: list, rootMargin: AHEAD },
      );
      observer = io;
      for (const row of waiting.values()) if (row.scrolls) io.observe(row.el);
      return () => {
        io.disconnect();
        if (observer === io) observer = null;
      };
    },
    /** Completes the rows in sight now, before the frame that shows them is painted: none is seen without its face. */
    fill() {
      if (!root) return;
      const rows = [...waiting].filter(([, row]) => row.scrolls);
      if (rows.length === 0) return;
      const view = root.getBoundingClientRect();
      for (const [key, { el }] of rows) {
        const at = el.getBoundingClientRect();
        // A row a closed part hides has no height; where nothing is laid out (a test), every row counts as in sight.
        if (view.height > 0 && (at.height === 0 || at.bottom < view.top || at.top > view.bottom)) continue;
        show(key);
      }
    },
    /** The pointer or the focus is at `target`, or that row is the open one: its row and the ones beside it. */
    touch(target: EventTarget | null) {
      const row = target instanceof Element ? target.closest("[data-channel-row]") : null;
      if (!root || !row || row === last) return;
      last = row;
      const rows = [...root.querySelectorAll("[data-channel-row]")];
      const at = rows.indexOf(row);
      for (const near of rows.slice(Math.max(0, at - AROUND), at + AROUND + 1)) {
        const id = near.getAttribute("data-channel-row");
        if (id) show(id);
      }
    },
    /** The focus came to a row not whole yet (a jump past what was near): whole now, with the focus on it. */
    focus(key: string, link: HTMLElement) {
      const href = link.getAttribute("href");
      flushSync(() => show(key));
      if (href) root?.querySelector<HTMLElement>(`a[href="${CSS.escape(href)}"]`)?.focus();
    },
  };
}

export type Reach = ReturnType<typeof createReach>;

/**
 * Whether a row is drawn whole, and the ref of its element while it isn't. `always`: on the icon rail, whose rows are
 * their faces alone and stand outside the list that scrolls.
 */
export function useReach(reach: Reach, key: string, scrolls: boolean, always = false) {
  const [reached, setWhole] = useState(() => reach.isWhole(key));
  const whole = reached || always;
  const ref = whole
    ? undefined
    : (el: Element | null) => (el ? reach.wait(key, { el, show: () => setWhole(true), scrolls }) : undefined);
  return [whole, ref] as const;
}
