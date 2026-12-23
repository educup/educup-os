import { afterEach, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { leaveAnimated } from "@/lib/leave";

const ROW = 40;
const LIST = 200;

/** A pane with a list of `rows`, each 40 tall in a list of 200, scrolled to `top`. */
function pane(rows: number, top: number, display = "flex") {
  const style = document.head.appendChild(document.createElement("style"));
  style.textContent = "[data-leaving] { animation-name: out }";
  document.body.innerHTML = `<aside><header>Thread</header><div class="list" style="display: ${display}">${Array.from(
    { length: rows },
    (_, i) => `<article id="m-${i}"><b>Row</b> ${i}</article>`,
  ).join("")}</div></aside>`;
  const list = document.querySelector(".list") as HTMLElement;
  list.scrollTop = top;
  return { aside: document.querySelector("aside") as HTMLElement, list };
}

const box = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
  const list = this.parentElement;
  if (this.className === "list") return new DOMRect(0, 60, 300, LIST);
  if (list?.className !== "list") return new DOMRect(0, 0, 0, 0);
  return new DOMRect(0, 60 - list.scrollTop + [...list.children].indexOf(this) * ROW, 300, ROW);
});
const sizes = {
  scrollHeight: (el: HTMLElement) => (el.className === "list" ? el.children.length * ROW : 0),
  clientHeight: (el: HTMLElement) => (el.className === "list" ? LIST : 0),
};
for (const [key, of] of Object.entries(sizes))
  Object.defineProperty(HTMLElement.prototype, key, {
    configurable: true,
    get(this: HTMLElement) {
      return of(this);
    },
  });

afterEach(() => {
  document.body.replaceChildren();
  document.head.querySelector("style:last-of-type")?.remove();
});

const copyOf = () => document.querySelector("[data-leaving]") as HTMLElement;
const words = () => [...copyOf().querySelectorAll("article")].map((row) => row.textContent);

test("a pane leaves with the rows in sight, the others keeping their room, scrolled where it was", () => {
  const { aside, list } = pane(30, 400);
  leaveAnimated([aside]);
  // Rows 10 to 14 fill the list, 400 down.
  expect(words()).toEqual(Array.from({ length: 30 }, (_, i) => (i >= 10 && i < 15 ? `Row ${i}` : "")));
  const copied = copyOf().querySelector(".list") as HTMLElement;
  expect(copied.scrollTop).toBe(400);
  expect(
    [...copied.children].every((row, i) => (i >= 10 && i < 15) !== Boolean((row as HTMLElement).style.height)),
  ).toBe(true);
  // Those in sight count at their own height from the first frame, never at a skipped row's.
  expect(
    [...copied.children].map((row) => (row as HTMLElement).style.getPropertyValue("content-visibility") === "visible"),
  ).toEqual(Array.from({ length: 30 }, (_, i) => i >= 10 && i < 15));
  // The pane itself is as it was: React takes it away next.
  expect(list.textContent).toContain("Row 29");
  expect(copyOf().querySelector("header")?.textContent).toBe("Thread");
});

test("a short list, and one whose columns every row widens, leave whole", () => {
  leaveAnimated([pane(6, 0).aside]);
  expect(words()).toHaveLength(6);
  expect(words().every(Boolean)).toBe(true);
  leaveAnimated([pane(30, 400, "grid").aside]);
  expect(words().every(Boolean)).toBe(true);
});

test("a row in sight that would stand elsewhere in the copy is brought back to its place", () => {
  const { aside } = pane(30, 400);
  const was = box.getMockImplementation() as (this: HTMLElement) => DOMRect;
  // Emptied, the rows above lose a margin their words gave them: 12 less before the first in sight.
  box.mockImplementation(function (this: HTMLElement) {
    const r = was.call(this);
    return this.tagName === "ARTICLE" && this.closest("[data-leaving]") ? new DOMRect(r.x, r.y - 12, 300, ROW) : r;
  });
  leaveAnimated([aside]);
  expect((copyOf().querySelector(".list") as HTMLElement).scrollTop).toBe(388);
  box.mockImplementation(was);
});
