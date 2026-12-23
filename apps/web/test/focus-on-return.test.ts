import { afterEach, beforeEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { keepFocusOnReturn } from "@/lib/focus-on-return";

/* Back from another site, the browser shows the page it had put aside, with nothing focused. */

let stop: () => void;
let box: HTMLTextAreaElement;
beforeEach(() => {
  document.body.innerHTML = "<textarea></textarea><button>other</button>";
  box = document.querySelector("textarea") as HTMLTextAreaElement;
  stop = keepFocusOnReturn();
});
afterEach(() => {
  stop();
  document.body.innerHTML = "";
});

const leave = () => window.dispatchEvent(new Event("pagehide"));
const back = (persisted = true) => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));

test("what had the focus as the page was put aside has it when it comes back", () => {
  box.focus();
  // Chrome takes it first, then says the page goes.
  box.blur();
  leave();
  back();
  expect(document.activeElement).toBe(box);
});

test("nothing takes it when nothing had it, when it is gone, or when something else has it by then", () => {
  leave();
  back();
  expect(document.activeElement).toBe(document.body);

  box.focus();
  box.blur();
  leave();
  const other = document.querySelector("button") as HTMLButtonElement;
  other.focus();
  back();
  expect(document.activeElement).toBe(other);

  box.focus();
  box.blur();
  leave();
  box.remove();
  back();
  expect(document.activeElement).toBe(document.body);
});

test("a page loaded anew focuses what it wants by itself", () => {
  box.focus();
  box.blur();
  leave();
  back(false);
  expect(document.activeElement).toBe(document.body);
});
