import { afterEach, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { selectingIn } from "@/lib/context-menu";

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = "";
});

/** Two lists with words. */
function lists() {
  document.body.innerHTML = "<div id='a'><p>one two</p></div><div id='b'><p>three</p></div>";
  return [document.getElementById("a"), document.getElementById("b")] as [HTMLElement, HTMLElement];
}

test("words selected inside it, and only there, count as selecting", () => {
  const [a, b] = lists();
  window.getSelection()?.selectAllChildren(a.firstElementChild as Element);
  expect(selectingIn(a)).toBe(true);
  expect(selectingIn(b)).toBe(false);
  expect(selectingIn(null)).toBe(false);
});

test("with nothing selected, or a caret in it, the page is not laid out to know", () => {
  const [a] = lists();
  let asked = 0;
  const said = { rangeCount: 0, type: "None", anchorNode: null as Node | null };
  const selection = Object.defineProperty(said, "isCollapsed", {
    get: () => {
      asked += 1;
      return true;
    },
  });
  const get = spyOn(window, "getSelection").mockReturnValue(selection as unknown as Selection);
  expect(selectingIn(a)).toBe(false);
  Object.assign(said, { rangeCount: 1, type: "Caret", anchorNode: a.firstElementChild });
  expect(selectingIn(a)).toBe(false);
  get.mockRestore();
  expect(asked).toBe(0);
});
