import { expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { act, cleanup, render } from "@testing-library/react";
import { useDarkTheme } from "../src/hooks/useDarkTheme";

test("tiles share one theme observer until the last tile leaves", async () => {
  const root = document.documentElement;
  const initial = root.dataset.theme;
  const saved = globalThis.MutationObserver;
  let watching = 0;
  globalThis.MutationObserver = class extends saved {
    override observe(target: Node, options?: MutationObserverInit) {
      if (target === root) watching++;
      super.observe(target, options);
    }
    override disconnect() {
      watching--;
      super.disconnect();
    }
  };
  function Tile() {
    return <span>{useDarkTheme() ? "D" : "L"}</span>;
  }
  try {
    root.dataset.theme = "light";
    const tiles = Array.from({ length: 100 }, (_, i) => String(i)).map((id) => <Tile key={id} />);
    const view = render(tiles);
    expect(watching).toBe(1);
    expect(view.container.textContent).toBe("L".repeat(100));
    await act(async () => {
      root.dataset.theme = "dark";
      await new Promise((r) => setTimeout(r, 5));
    });
    expect(view.container.textContent).toBe("D".repeat(100));
    view.rerender(tiles.slice(0, 1));
    expect(watching).toBe(1);
    view.unmount();
    expect(watching).toBe(0);
  } finally {
    cleanup();
    globalThis.MutationObserver = saved;
    if (initial === undefined) delete root.dataset.theme;
    else root.dataset.theme = initial;
  }
});
