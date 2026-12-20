import { afterEach, expect, jest, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, render } from "@testing-library/react";
import { Suspense } from "react";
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
