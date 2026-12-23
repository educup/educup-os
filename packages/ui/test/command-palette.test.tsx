import { afterEach, beforeEach, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { CommandPalette, filterPalette, type PaletteItem } from "../src/components/CommandPalette";

/* ⌘K on a large workspace: its rows are drawn as they are scrolled near, and everything else is as if all were. */

const realObserver = globalThis.IntersectionObserver;
let watched: Map<Element, (near: boolean) => void>;
beforeEach(() => {
  watched = new Map();
  globalThis.IntersectionObserver = class {
    constructor(private readonly seen: IntersectionObserverCallback) {}
    observe(el: Element) {
      watched.set(el, (isIntersecting) =>
        this.seen([{ isIntersecting, target: el } as IntersectionObserverEntry], this as never),
      );
    }
    unobserve(el: Element) {
      watched.delete(el);
    }
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
});
afterEach(() => {
  cleanup();
  globalThis.IntersectionObserver = realObserver;
});

const places = (n: number): PaletteItem[] =>
  Array.from({ length: n }, (_, i) => ({
    key: `c${i}`,
    group: i < 5 ? "Lately" : "Go to",
    label: `Place ${i}`,
    onSelect: () => chosen.push(i),
  }));
const chosen: number[] = [];
const open = (items: PaletteItem[] | ((typed: boolean) => PaletteItem[])) =>
  render(
    <CommandPalette
      open
      onOpenChange={() => {}}
      items={items}
      label="Go"
      placeholder="Go"
      listLabel="Results"
      emptyText={(q) => `Nothing for ${q}`}
    />,
  );
const list = () => screen.getByRole("listbox", { name: "Results" });
const options = () => within(list()).getAllByRole("option");
const field = () => screen.getByRole("combobox");
const active = () => document.getElementById(field().getAttribute("aria-activedescendant") ?? "");
const waiting = () => [...list().querySelectorAll<HTMLElement>("[data-block]")];

test("a long list draws its first rows, and each block of the rest once it is scrolled near", async () => {
  open(places(1000));
  expect(options()).toHaveLength(40);
  // The others stand at their rows' height, and every row says its place among all.
  expect(waiting()).toHaveLength(24);
  expect(waiting()[0]?.style.height).toBe("calc(40 * var(--option-h) + 78px)");
  expect(options()[0]?.getAttribute("aria-setsize")).toBe("1000");
  expect(options()[39]?.getAttribute("aria-posinset")).toBe("40");
  const third = waiting()[2] as Element;
  await act(async () => watched.get(third)?.(true));
  expect(options()).toHaveLength(80);
  expect(options()[40]?.textContent).toContain("Place 120");
  // Scrolled away, it stays.
  expect(waiting()).toHaveLength(23);
});

test("the arrows reach every row: the one they are on is always drawn and named by the field", async () => {
  open(places(1000));
  await act(async () => fireEvent.keyDown(field(), { key: "ArrowUp" }));
  expect(active()?.textContent).toContain("Place 999");
  expect(active()?.getAttribute("aria-selected")).toBe("true");
  await act(async () => fireEvent.keyDown(field(), { key: "Enter" }));
  expect(chosen).toEqual([999]);
});

test("the row the arrows move to comes into view; one the pointer moves to stays where it is", async () => {
  const brought: string[] = [];
  const real = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (this: Element, how) {
    brought.push(`${this.textContent} ${(how as ScrollIntoViewOptions).block}`);
  };
  try {
    open(places(1000));
    await act(async () => fireEvent.keyDown(field(), { key: "ArrowDown" }));
    expect(brought).toEqual([expect.stringMatching(/^Place 1.*nearest$/)]);
    // Round to the last: drawn only now, and brought into view all the same. Its heading comes with a group's first row.
    for (let i = 0; i < 2; i++) await act(async () => fireEvent.keyDown(field(), { key: "ArrowUp" }));
    expect(brought.at(-1)).toMatch(/^Place 999.*nearest$/);
    const before = brought.length;
    await act(async () => fireEvent.pointerMove(options()[7] as Element));
    expect(active()?.textContent).toContain("Place 7");
    expect(brought).toHaveLength(before);
  } finally {
    Element.prototype.scrollIntoView = real;
  }
});

test("another query starts at its own first rows", async () => {
  open(places(1000));
  await act(async () => watched.get(waiting()[2] as Element)?.(true));
  await act(async () => fireEvent.change(field(), { target: { value: "place 1" } }));
  expect(options()).toHaveLength(40);
  expect(options()[0]?.textContent).toContain("Place 1");
  await act(async () => fireEvent.change(field(), { target: { value: "place 999" } }));
  expect(options()).toHaveLength(1);
  expect(waiting()).toHaveLength(0);
});

test("without an observer, every row is drawn", () => {
  // @ts-expect-error a browser without it
  globalThis.IntersectionObserver = undefined;
  open(places(300));
  expect(options()).toHaveLength(300);
});

test("what only a query finds is asked for once something is typed", async () => {
  const asked: boolean[] = [];
  const hidden: PaletteItem = { key: "h", group: "Agents", label: "Ada model", searchOnly: true, onSelect: () => {} };
  open((typed) => {
    asked.push(typed);
    return typed ? [...places(3), hidden] : places(3);
  });
  expect(asked).not.toContain(true);
  await act(async () => fireEvent.change(field(), { target: { value: "ada" } }));
  expect(asked).toContain(true);
  expect(options().map((o) => o.textContent)).toEqual([expect.stringContaining("Ada model")]);
});

test("the words are folded once and the answers stay: accents, case, every word, an option of its subject", () => {
  const items: PaletteItem[] = [
    { key: "1", group: "g", label: "Início", sub: "página", onSelect: () => {} },
    { key: "2", group: "g", label: "Ada · Model", keywords: "ada options", subject: "Ada ada", onSelect: () => {} },
  ];
  for (let again = 0; again < 2; again++) {
    expect(filterPalette(items, "INICIO pagina").map((i) => i.key)).toEqual(["1"]);
    expect(filterPalette(items, "ada").map((i) => i.key)).toEqual([]);
    expect(filterPalette(items, "ada mod").map((i) => i.key)).toEqual(["2"]);
  }
});
