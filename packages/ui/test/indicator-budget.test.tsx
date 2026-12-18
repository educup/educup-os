import { expect, jest, spyOn, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { cleanup, render } from "@testing-library/react";
import { PixelSpinner } from "../src/components/PixelSpinner";
import { useCanvas } from "../src/components/RunPixels";

test("fifty pairs of indicators share two clocks and sleep when hidden", () => {
  jest.useFakeTimers();
  let paints = 0;
  const context = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({
    clearRect() {
      paints++;
    },
    fillRect() {},
  })) as unknown as HTMLCanvasElement["getContext"]);
  const io = globalThis.IntersectionObserver;
  const oldMedia = Object.getOwnPropertyDescriptor(globalThis, "matchMedia");
  const motion = Object.assign(new EventTarget(), { matches: false });
  const hidden = Object.getOwnPropertyDescriptor(document, "hidden");
  const targets = new Map<Element, IntersectionObserverCallback>();
  function Mark({ moving }: { moving: boolean }) {
    const ref = useCanvas(() => {
      paints++;
    }, moving);
    return <canvas ref={ref} />;
  }
  const list = (moving: boolean) =>
    Array.from({ length: 50 }, (_, i) => (
      <div key={String(i)}>
        <PixelSpinner color="amber" />
        <Mark moving={moving} />
      </div>
    ));
  try {
    Object.defineProperty(globalThis, "matchMedia", { configurable: true, value: () => motion });
    globalThis.IntersectionObserver = class {
      constructor(private cb: IntersectionObserverCallback) {}
      observe(el: Element) {
        targets.set(el, this.cb);
      }
      unobserve(el: Element) {
        targets.delete(el);
      }
      disconnect() {}
    } as unknown as typeof IntersectionObserver;
    const base = jest.getTimerCount();
    const view = render(list(true));
    expect(paints).toBe(100);
    expect(jest.getTimerCount() - base).toBe(0);
    jest.advanceTimersByTime(5000);
    expect(paints).toBe(100);
    expect(targets.size).toBe(100);
    for (const [target, cb] of targets)
      cb([{ target, isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    expect(jest.getTimerCount() - base).toBe(2);
    function hide(value: boolean) {
      Object.defineProperty(document, "hidden", { configurable: true, value });
      document.dispatchEvent(new Event("visibilitychange"));
    }
    hide(true);
    expect(jest.getTimerCount() - base).toBe(0);
    jest.advanceTimersByTime(5000);
    expect(paints).toBe(100);
    hide(false);
    expect(jest.getTimerCount() - base).toBe(2);
    motion.matches = true;
    motion.dispatchEvent(new Event("change"));
    expect(jest.getTimerCount() - base).toBe(0);
    expect(paints).toBe(200);
    motion.matches = false;
    motion.dispatchEvent(new Event("change"));
    expect(jest.getTimerCount() - base).toBe(2);
    view.rerender(list(false));
    expect(targets.size).toBe(50);
    expect(jest.getTimerCount() - base).toBe(1);
    cleanup();
    expect(targets.size).toBe(0);
    expect(jest.getTimerCount() - base).toBe(0);
  } finally {
    cleanup();
    context.mockRestore();
    if (oldMedia) Object.defineProperty(globalThis, "matchMedia", oldMedia);
    else Reflect.deleteProperty(globalThis, "matchMedia");
    globalThis.IntersectionObserver = io;
    if (hidden) Object.defineProperty(document, "hidden", hidden);
    else Reflect.deleteProperty(document, "hidden");
    jest.useRealTimers();
  }
});
