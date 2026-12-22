import { expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";
import { subscribeWindow, windowActive } from "@/hooks/useWindowActive";

setupDom();

test("a window the app says is behind another is not the one the person is on, whatever its page says", async () => {
  const focus = spyOn(document, "hasFocus").mockReturnValue(true);
  const root = document.documentElement;
  let told = 0;
  const off = subscribeWindow(() => told++);
  try {
    expect(windowActive()).toBe(true);
    root.toggleAttribute("data-window-inactive", true);
    await Promise.resolve();
    expect([windowActive(), told]).toEqual([false, 1]);
    root.toggleAttribute("data-window-inactive", false);
    await Promise.resolve();
    expect([windowActive(), told]).toEqual([true, 2]);
    off();
    root.toggleAttribute("data-window-inactive", true);
    await Promise.resolve();
    expect(told).toBe(2);
  } finally {
    off();
    root.removeAttribute("data-window-inactive");
    focus.mockRestore();
  }
});
