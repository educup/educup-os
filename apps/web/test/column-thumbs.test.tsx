import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { wakeColumns } from "@/lib/column-thumbs";

/** What the browser says of the control with the focus: a ring on it or not. */
let ring = true;
const matches = Element.prototype.matches;
Element.prototype.matches = function (selector: string) {
  return selector === ":focus-visible" ? ring && this === document.activeElement : matches.call(this, selector);
};
afterEach(() => document.body.replaceChildren());

const page = () => {
  document.body.innerHTML = `<div class="shell"><div class="sidebar__scroll"><button id="row"></button></div>
    <main class="shell__main"><button id="head"></button><div class="page-split"><section id="list"><textarea></textarea></section></div></main></div>
    <div class="ac-dialog"><button id="over"></button></div>`;
  const awake = () => [...document.querySelectorAll("[data-awake]")].map((e) => e.id || e.className);
  const focus = (selector: string) => document.querySelector<HTMLElement>(selector)?.focus();
  const point = (selector: string | null) => {
    const to = selector ? document.querySelector(selector) : null;
    if (to) to.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    else document.body.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: null }));
  };
  return { awake, focus, point };
};

test("the columns around a focus with a ring are marked, each one that holds it, and only while it does", () => {
  wakeColumns();
  const { awake, focus } = page();
  focus("textarea");
  expect(awake()).toEqual(["shell__main", "list"]);
  focus("#head");
  expect(awake()).toEqual(["shell__main"]);
  focus("#row");
  expect(awake()).toEqual(["sidebar__scroll"]);
  // Over the page: no column holds it.
  focus("#over");
  expect(awake()).toEqual([]);
  focus("textarea");
  document.querySelector("textarea")?.blur();
  expect(awake()).toEqual([]);
});

test("a control the pointer focused marks nothing until a key turns its ring on", () => {
  wakeColumns();
  const { awake, focus } = page();
  ring = false;
  focus("#head");
  expect(awake()).toEqual([]);
  ring = true;
  document.querySelector("#head")?.dispatchEvent(new KeyboardEvent("keyup", { key: "a", bubbles: true }));
  expect(awake()).toEqual(["shell__main"]);
});

test("the pointer wakes the columns it is on, beside the ones the keyboard is in, and leaves none behind", () => {
  wakeColumns();
  const { awake, focus, point } = page();
  ring = true;
  point("#list");
  expect(awake()).toEqual(["shell__main", "list"]);
  point("#head");
  expect(awake()).toEqual(["shell__main"]);
  // Writing in the work area with the pointer on the list of channels: both.
  focus("textarea");
  point("#row");
  expect(awake()).toEqual(["sidebar__scroll", "shell__main", "list"]);
  // On a menu over the page, then off the page.
  point("#over");
  expect(awake()).toEqual(["shell__main", "list"]);
  point("#head");
  document.querySelector("textarea")?.blur();
  expect(awake()).toEqual(["shell__main"]);
  point(null);
  expect(awake()).toEqual([]);
});
