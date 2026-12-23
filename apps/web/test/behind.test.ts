import { afterEach, beforeEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { putBehind } from "@/lib/behind";

const later = (ms = 90) => new Promise((ok) => setTimeout(ok, ms));
const add = (parent: Element = document.body) => parent.appendChild(document.createElement("div"));
/** Whatever of these is in reach, as a sheet looks for what is behind it. */
const inReach = (els: HTMLElement[]) => () => els.filter((el) => !el.inert);

// Closed by the pointer unless a test presses a key: another file's last key is remembered in the same run.
beforeEach(() => void document.dispatchEvent(new Event("pointerdown")));
afterEach(async () => {
  await later();
  document.body.replaceChildren();
});

test("the page goes out of reach a moment after the sheet, and comes back a moment after it closes, the focus then", async () => {
  const [page, sheet] = [add(), add()];
  const said: string[] = [];
  const giveBack = putBehind(sheet, inReach([page]));
  expect(page.inert).toBe(false);
  await later();
  expect(page.inert).toBe(true);
  giveBack(() => said.push(page.inert ? "still out of reach" : "in reach"));
  expect(page.inert).toBe(true);
  await later();
  expect(page.inert).toBe(false);
  expect(said).toEqual(["in reach"]);
});

test("closed before the page went out of reach, or with the page changing in the same commit, it waits for nothing", async () => {
  const [page, sheet] = [add(), add()];
  const said: number[] = [];
  putBehind(sheet, inReach([page]))(() => said.push(1));
  expect(said).toEqual([1]);
  await later();
  expect(page.inert).toBe(false);
  const giveBack = putBehind(sheet, inReach([page]));
  await later();
  giveBack(() => said.push(2), true);
  expect([page.inert, ...said]).toEqual([false, 1, 2]);
});

test("a sheet in another's place takes over its page, never let go of in between", async () => {
  const [page, first, second] = [add(), add(), add()];
  const giveBack = putBehind(first, inReach([page]));
  await later();
  const changes: boolean[] = [];
  const watch = new MutationObserver(() => changes.push(page.inert));
  watch.observe(page, { attributes: true });
  giveBack(() => {});
  const giveBackToo = putBehind(second, inReach([page]));
  await later();
  expect([page.inert, ...changes]).toEqual([true]);
  giveBackToo(() => {});
  await later();
  expect([page.inert, ...changes]).toEqual([false, false]);
  watch.disconnect();
});

test("a sheet opened inside what the last one held is in reach at once", async () => {
  const [shell, menu] = [add(), add()];
  const sheet = add(shell);
  const giveBack = putBehind(menu, inReach([shell]));
  await later();
  giveBack(() => {});
  putBehind(sheet, inReach([]));
  expect(shell.inert).toBe(false);
});

test("over another sheet, it gives back only what it took itself", async () => {
  const [page, under, over] = [add(), add(), add()];
  const closeUnder = putBehind(under, inReach([page]));
  await later();
  const closeOver = putBehind(over, inReach([page, under]));
  await later();
  expect([page.inert, under.inert]).toEqual([true, true]);
  closeOver(() => {});
  await later();
  expect([page.inert, under.inert]).toEqual([true, false]);
  closeUnder(() => {});
  await later();
  expect(page.inert).toBe(false);
});

test("closed with a key, the page and the focus come back at once: what is typed next isn't lost", async () => {
  const [page, sheet] = [add(), add()];
  const said: string[] = [];
  const giveBack = putBehind(sheet, inReach([page]));
  await later();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  giveBack(() => said.push("focus"));
  expect([page.inert, ...said]).toEqual([false, "focus"]);
  document.dispatchEvent(new Event("pointerdown", { bubbles: true }));
});

test("closed by who hears the key first, on the window, it comes back at once too", async () => {
  const [page, sheet] = [add(), add()];
  const giveBack = putBehind(sheet, inReach([page]));
  await later();
  const atOnce: boolean[] = [];
  const close = () => {
    giveBack(() => {});
    atOnce.push(!page.inert);
  };
  window.addEventListener("keydown", close, { capture: true, once: true });
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(atOnce).toEqual([true]);
});

test("a dialog that opens before the page goes out of reach stays in reach", async () => {
  const [page, sheet] = [add(), add()];
  const giveBack = putBehind(sheet, () => [...document.body.children].filter((el) => el !== sheet) as HTMLElement[]);
  const dialog = add();
  await later();
  expect([page.inert, dialog.inert]).toEqual([true, false]);
  giveBack(() => {}, true);
  expect(page.inert).toBe(false);
});
