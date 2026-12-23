import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { trackColumnKeys } from "@/lib/column-keys";

afterEach(() => {
  document.body.innerHTML = "";
});

const frame = () => new Promise((ok) => requestAnimationFrame(() => ok(undefined)));

test("a column is marked while what has the focus in it shows it, and not again on each step inside it", async () => {
  // Stands in for the browser's own judgement: what the keyboard reached.
  const seen = new Set<Element>();
  const matches = Element.prototype.matches;
  const judged = function (this: Element, selector: string) {
    return selector === ":focus-visible" ? seen.has(this) : matches.call(this, selector);
  };
  Element.prototype.matches = judged as typeof matches;
  try {
    document.body.innerHTML = `
      <aside class="sidebar"><div class="sidebar__scroll"><a href="#s" id="side"></a></div></aside>
      <main class="shell__main" style="padding: 16px"><button id="one"></button><div class="page-split"><section id="part" style="padding: 16px"><button id="two"></button><button id="three"></button></section></div></main>`;
    const at = (id: string) => document.getElementById(id) as HTMLElement;
    const marked = () => [...document.querySelectorAll("[data-keys]")].map((e) => e.id || e.className);
    const keys = (id: string) => {
      seen.add(at(id));
      at(id).focus();
    };
    trackColumnKeys();
    // Focused with a press: no ring, no mark.
    at("one").focus();
    expect(marked()).toEqual([]);
    keys("two");
    expect(marked()).toEqual(["shell__main", "part"]);
    const changes: MutationRecord[] = [];
    const watch = new MutationObserver((l) => void changes.push(...l));
    watch.observe(document.body, { subtree: true, attributeFilter: ["data-keys"] });
    keys("three");
    changes.push(...watch.takeRecords());
    watch.disconnect();
    expect(changes).toHaveLength(0);
    // Out of the split, still in the page; then to the sidebar.
    keys("one");
    expect(marked()).toEqual(["shell__main"]);
    keys("side");
    expect(marked()).toEqual(["sidebar__scroll"]);
    // Nowhere.
    at("side").blur();
    await frame();
    expect(marked()).toEqual([]);
    // Gone with what was pressed.
    keys("two");
    at("two").remove();
    at("one").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await frame();
    await frame();
    expect(marked()).toEqual([]);
  } finally {
    Element.prototype.matches = matches;
  }
});
