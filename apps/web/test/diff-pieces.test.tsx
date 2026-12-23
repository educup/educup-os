import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup } from "@testing-library/react";
import { DiffView } from "@/components/artifacts/views";
import { createFakeApi, seedState } from "./fake-api";
import { renderPage } from "./render";

/**
 * A long diff comes in by pieces: what a screen shows at once, the rest after it a piece a frame, every line there in
 * the end and in order, in one view and in the other. A short one is drawn whole, its lines right in their box.
 */

afterEach(cleanup);

const patch = (lines: number, from = 0) =>
  [
    `@@ -1,${lines} +1,${lines} @@`,
    ...Array.from({ length: lines - 1 }, (_, i) => `${i % 3 === 1 ? "+" : i % 3 === 2 ? "-" : " "}line ${from + i}`),
  ].join("\n");

const lines = () => [...document.querySelectorAll<HTMLElement>(".ac-diff__line")];
const words = () => lines().map((l) => l.querySelector(".ac-diff__text")?.lastChild?.textContent);
const frame = () => act(async () => new Promise((ok) => requestAnimationFrame(() => setTimeout(ok, 5))));
async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await frame();
  expect(done()).toBe(true);
}
const show = async (files: { path: string; patch: string }[], mode: "unified" | "split" = "unified") => {
  const page = await renderPage(<DiffView files={files} mode={mode} />, { api: createFakeApi(seedState()) });
  return page;
};

describe("a long diff", () => {
  test("shows its first lines at once and all of them, in order, soon after", async () => {
    // How many lines each change of the page left on it, from the first.
    const drawn: number[] = [];
    const seen = new MutationObserver(() => {
      if (lines().length) drawn.push(lines().length);
    });
    seen.observe(document.body, { subtree: true, childList: true });
    await show([
      { path: "src/a.ts", patch: patch(300) },
      { path: "src/b.ts", patch: patch(100, 1000) },
    ]);
    await until(() => lines().length === 400);
    seen.disconnect();
    expect(drawn[0]).toBe(120);
    expect(words().slice(1, 300)).toEqual(Array.from({ length: 299 }, (_, i) => `line ${i}`));
    expect(words().slice(301)).toEqual(Array.from({ length: 99 }, (_, i) => `line ${1000 + i}`));
    // Nothing is left having its turn: every piece out of sight may be skipped.
    await until(() => !document.querySelector("[data-laying]"));
    expect(document.querySelectorAll(".artifact-lines")).toHaveLength(4);
    // And none for good, once the page is quiet: a screen reader finds no lines in a piece skipped.
    await until(() => document.querySelectorAll(".artifact-lines[data-drawn]").length === 4);
  });

  test("another width gives every piece its turn to be measured again, once the width stays", async () => {
    let resized: (width: number) => void = () => {};
    const real = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(says: ResizeObserverCallback) {
        resized = (width) => says([{ contentRect: { width } } as ResizeObserverEntry], this as never);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as never;
    try {
      const page = await show([{ path: "src/a.ts", patch: patch(300) }]);
      await until(() => lines().length === 300 && !document.querySelector("[data-laying]"));
      const measured = new Set<Node>();
      const turns = new MutationObserver((changes) => {
        for (const c of changes) measured.add(c.target);
      });
      turns.observe(document.body, { subtree: true, attributeFilter: ["data-laying"] });
      const handle = document.body.appendChild(document.createElement("div"));
      handle.className = "ac-resize";
      handle.dataset.active = "";
      act(() => resized(600));
      act(() => resized(500));
      // Held still in the middle of a drag, that isn't the width that stays.
      await act(async () => new Promise((ok) => setTimeout(ok, 800)));
      expect(measured.size).toBe(0);
      handle.remove();
      await until(() => measured.size === 3 && !document.querySelector("[data-laying]"));
      turns.disconnect();
      page.unmount();
    } finally {
      globalThis.ResizeObserver = real;
    }
  });

  test("a short one, of several files too, is there whole at once, its lines in their box with no piece around", async () => {
    await show([
      { path: "src/a.ts", patch: patch(40) },
      { path: "src/none.bin", patch: "" },
      { path: "src/b.ts", patch: patch(60) },
    ]);
    expect(document.querySelectorAll(".artifact-file")).toHaveLength(3);
    expect(lines()).toHaveLength(100);
    expect(document.querySelector(".artifact-lines")).toBeNull();
    expect(lines()[0]?.parentElement?.className).toContain("ac-diff");
  });
});
