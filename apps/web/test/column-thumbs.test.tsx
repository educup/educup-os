import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { markKeyedColumns } from "@/lib/column-thumbs";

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
  const keyed = () => [...document.querySelectorAll("[data-keyed]")].map((e) => e.id || e.className);
  const focus = (selector: string) => document.querySelector<HTMLElement>(selector)?.focus();
  return { keyed, focus };
};

test("the columns around a focus with a ring are marked, each one that holds it, and only while it does", () => {
  markKeyedColumns();
  const { keyed, focus } = page();
  focus("textarea");
  expect(keyed()).toEqual(["shell__main", "list"]);
  focus("#head");
  expect(keyed()).toEqual(["shell__main"]);
  focus("#row");
  expect(keyed()).toEqual(["sidebar__scroll"]);
  // Over the page: no column holds it.
  focus("#over");
  expect(keyed()).toEqual([]);
  focus("textarea");
  document.querySelector("textarea")?.blur();
  expect(keyed()).toEqual([]);
});

test("a control the pointer focused marks nothing until a key turns its ring on", () => {
  markKeyedColumns();
  const { keyed, focus } = page();
  ring = false;
  focus("#head");
  expect(keyed()).toEqual([]);
  ring = true;
  document.querySelector("#head")?.dispatchEvent(new KeyboardEvent("keyup", { key: "a", bubbles: true }));
  expect(keyed()).toEqual(["shell__main"]);
});
