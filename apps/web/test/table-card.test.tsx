import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, render } from "@testing-library/react";
import { Activity } from "react";
import { TableCard } from "@/components/TableCard";

/** A stand-in for the browser's layout: what each table measures, and every read and write in the order they came. */
let log: string[] = [];
let wide = true;
let observers: { cb: ResizeObserverCallback; seen: Set<Element> }[] = [];
const native = globalThis.ResizeObserver;
const undo: (() => void)[] = [];

function measured(name: string, get: (el: HTMLElement) => number) {
  const before = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name);
  Object.defineProperty(HTMLElement.prototype, name, {
    configurable: true,
    get(this: HTMLElement) {
      if (this.closest(".table-card__body")) log.push("read");
      return get(this);
    },
  });
  undo.push(() => {
    if (before) Object.defineProperty(HTMLElement.prototype, name, before);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
  });
}

beforeEach(() => {
  log = [];
  wide = true;
  observers = [];
  globalThis.ResizeObserver = class {
    entry: { cb: ResizeObserverCallback; seen: Set<Element> };
    constructor(cb: ResizeObserverCallback) {
      this.entry = { cb, seen: new Set() };
      observers.push(this.entry);
    }
    observe(el: Element) {
      this.entry.seen.add(el);
    }
    unobserve(el: Element) {
      this.entry.seen.delete(el);
    }
    disconnect() {
      this.entry.seen.clear();
    }
  } as unknown as typeof ResizeObserver;
  measured("clientWidth", () => 300);
  measured("scrollWidth", () => (wide ? 500 : 300));
  measured("offsetWidth", () => 40);
  measured("offsetHeight", () => 112);
  measured("clientHeight", () => 100);
  const set = CSSStyleDeclaration.prototype.setProperty;
  CSSStyleDeclaration.prototype.setProperty = function (this: CSSStyleDeclaration, ...args) {
    if (String(args[0]).startsWith("--table-card")) log.push("write");
    return set.apply(this, args);
  };
  undo.push(() => {
    CSSStyleDeclaration.prototype.setProperty = set;
  });
});
afterEach(() => {
  cleanup();
  for (const back of undo.splice(0)) back();
  globalThis.ResizeObserver = native;
});

/** The browser says the sizes of what is watched, as it does after laying the page out and before it paints. */
const laidOut = () =>
  act(async () => {
    for (const { cb, seen } of observers) {
      const entries = [...seen].map((target) => ({ target }) as unknown as ResizeObserverEntry);
      if (entries.length > 0) cb(entries, {} as ResizeObserver);
    }
  });

const table = (key: string) => (
  <TableCard
    key={key}
    header={["#", "Tela", "Antes"]}
    rows={[
      ["1", "Canal", "900 ms"],
      ["2", "Conversa", "400 ms"],
    ]}
    align={[undefined, undefined, undefined] as never}
    inline={(text) => text}
  />
);
const conversation = (mode: "visible" | "hidden") => (
  <Activity mode={mode}>{["a", "b", "c"].map((key) => table(key))}</Activity>
);

describe("tables in a conversation", () => {
  test("are measured together once laid out: every read before the first write", async () => {
    const { container } = render(conversation("visible"));
    expect(log).toEqual([]);
    await laidOut();
    expect(log.filter((x) => x === "write").length).toBeGreaterThan(0);
    expect(log.lastIndexOf("read")).toBeLessThan(log.indexOf("write"));
    const boxes = [...container.querySelectorAll<HTMLElement>(".table-card__body")];
    expect(boxes.map((b) => b.dataset.more)).toEqual(["end", "end", "end"]);
    expect(boxes[0]?.style.getPropertyValue("--table-card-bar")).toBe("12px");
    const scroller = boxes[0]?.querySelector<HTMLElement>(".table-card__scroll");
    // The first column only counts the rows: the second stands right after it, and both keep their room.
    expect(scroller?.style.getPropertyValue("--table-card-stick")).toBe("40px");
    expect(scroller?.style.scrollPaddingLeft).toBe("80px");
  });

  test("back on screen, nothing is asked as they mount and nothing is written when nothing changed", async () => {
    const { container, rerender } = render(conversation("visible"));
    await laidOut();
    await act(async () => rerender(conversation("hidden")));
    log = [];
    await act(async () => rerender(conversation("visible")));
    expect(log).toEqual([]);
    await laidOut();
    expect(log).not.toContain("write");
    expect(container.querySelector<HTMLElement>(".table-card__body")?.dataset.more).toBe("end");
  });

  test("one with room again loses its fade, and one that always fit is never written on", async () => {
    const { container } = render(conversation("visible"));
    await laidOut();
    wide = false;
    await laidOut();
    expect(container.querySelector("[data-more]")).toBeNull();
    cleanup();
    log = [];
    render(conversation("visible"));
    await laidOut();
    expect(log).not.toContain("write");
  });
});
