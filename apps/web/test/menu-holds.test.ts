import { expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { menuHolds } from "@/lib/menu-holds";

const tick = () => new Promise((done) => setTimeout(done, 0));
function list() {
  const el = document.createElement("div");
  el.innerHTML = '<article><button aria-haspopup="menu" aria-expanded="false"></button></article><details></details>';
  document.body.append(el);
  return { el, trigger: el.querySelector("button") as HTMLElement };
}

test("nothing open in the list: it follows", () => {
  const { el } = list();
  // Something folded open (an agent's steps) is no menu.
  el.querySelector("details")?.setAttribute("aria-expanded", "true");
  expect(menuHolds(el, () => {})).toBe(false);
});

test("a row's menu holds it, and once closed it follows once, as last asked", async () => {
  const { el, trigger } = list();
  const ran: string[] = [];
  trigger.setAttribute("aria-expanded", "true");
  expect(menuHolds(el, () => ran.push("first"))).toBe(true);
  expect(menuHolds(el, () => ran.push("second"))).toBe(true);
  el.append(document.createElement("article"));
  await tick();
  expect(ran).toEqual([]);
  trigger.setAttribute("aria-expanded", "false");
  await tick();
  expect(ran).toEqual(["second"]);
  expect(menuHolds(el, () => {})).toBe(false);
});

test("its row gone, it follows; the list gone, nothing runs", async () => {
  for (const [gone, runs] of [
    ["row", 1],
    ["list", 0],
  ] as const) {
    const { el, trigger } = list();
    let ran = 0;
    trigger.setAttribute("aria-expanded", "true");
    menuHolds(el, () => ran++);
    (gone === "row" ? trigger.closest("article") : el)?.remove();
    await tick();
    expect(ran).toBe(runs);
  }
});
