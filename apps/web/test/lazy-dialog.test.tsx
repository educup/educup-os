import { afterEach, expect, jest, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, render } from "@testing-library/react";
import { Suspense, startTransition, useState } from "react";
import { createRoot } from "react-dom/client";
import { lazyDialog, preloadDialogs } from "@/lib/lazy-dialog";

afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

test("idle loading respects data saver and only warms opted-in dialogs, once", async () => {
  jest.useFakeTimers();
  const schedule = spyOn(window, "setTimeout").mockImplementation(globalThis.setTimeout as typeof window.setTimeout);
  const cancel = spyOn(window, "clearTimeout").mockImplementation(
    globalThis.clearTimeout as typeof window.clearTimeout,
  );
  let idle = 0;
  let opens = 0;
  lazyDialog(async () => {
    idle++;
    return () => null;
  }, "idle");
  const Rare = lazyDialog(async () => {
    opens++;
    return () => <span>Loaded</span>;
  });
  const original = Object.getOwnPropertyDescriptor(navigator, "connection");
  try {
    for (const connection of [{ saveData: true }, { effectiveType: "3g" }]) {
      Object.defineProperty(navigator, "connection", { configurable: true, value: connection });
      expect(preloadDialogs()).toBeUndefined();
    }
    Object.defineProperty(navigator, "connection", { configurable: true, value: { effectiveType: "4g" } });
    preloadDialogs()?.();
    jest.advanceTimersByTime(9000);
    expect(idle).toBe(0);
    preloadDialogs();
    preloadDialogs();
    jest.advanceTimersByTime(9000);
    expect(idle).toBe(1);
    expect(opens).toBe(0);
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <Rare />
        </Suspense>,
      );
    });
    expect(opens).toBe(1);
    expect(document.body.textContent).toContain("Loaded");
  } finally {
    schedule.mockRestore();
    cancel.mockRestore();
    if (original) Object.defineProperty(navigator, "connection", original);
    else Reflect.deleteProperty(navigator, "connection");
  }
});

test("what is typed in a part stays when it is drawn again, whenever its code came", async () => {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const acts = env.IS_REACT_ACT_ENVIRONMENT;
  // As in the browser: with `act`, React never goes on with a page change where it stopped for the code.
  env.IS_REACT_ACT_ENVIRONMENT = false;
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  try {
    for (const change of [startTransition, (run: () => void) => run()]) {
      const Part = lazyDialog(async () => ({ n }: { n: number }) => <input data-n={n} />);
      let draw = (_: number) => {};
      const Page = () => {
        const [n, set] = useState(0);
        draw = set;
        return <Suspense fallback={null}>{n > 0 && <Part n={n} />}</Suspense>;
      };
      const host = document.createElement("div");
      const root = createRoot(host);
      const input = () => host.querySelector("input");
      const drawn = async (n: number) => {
        for (let i = 0; i < 100 && input()?.dataset.n !== String(n); i++) await wait(10);
      };
      root.render(<Page />);
      await wait(20);
      change(() => draw(1));
      await drawn(1);
      const typedIn = input();
      draw(2);
      await drawn(2);
      expect(input()?.dataset.n).toBe("2");
      expect(input()).toBe(typedIn);
      root.unmount();
    }
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = acts;
  }
});
