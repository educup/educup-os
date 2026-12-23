import { expect, jest, test } from "bun:test";
import { canvasLoop } from "../src/canvas-loop";
import { setupDom } from "../testing/dom";

setupDom();

for (const interval of [40, 90]) {
  test(`the ${interval} ms clock sleeps off screen and resumes once when visible`, () => {
    jest.useFakeTimers();
    const saved = new Map<string, PropertyDescriptor | undefined>();
    function replace(name: string, value: unknown) {
      saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      Object.defineProperty(globalThis, name, { configurable: true, value });
    }
    const frames = new Map<number, FrameRequestCallback>();
    let id = 0;
    let report!: (entries: Partial<IntersectionObserverEntry>[]) => void;
    let disconnected = false;
    const media = Object.assign(new EventTarget(), { matches: false });
    const a = { canvas: document.createElement("canvas") };
    const b = { canvas: document.createElement("canvas") };
    const draws: (typeof a)[] = [];
    const loop = canvasLoop((item: typeof a) => draws.push(item), interval, false);
    const cleanups: Array<() => void> = [];
    try {
      replace("requestAnimationFrame", (fn: FrameRequestCallback) => {
        frames.set(++id, fn);
        return id;
      });
      replace("cancelAnimationFrame", (key: number) => frames.delete(key));
      replace("matchMedia", () => media);
      replace(
        "IntersectionObserver",
        class {
          constructor(fn: typeof report) {
            report = fn;
          }
          observe() {}
          unobserve() {}
          disconnect() {
            disconnected = true;
          }
        },
      );
      const show = (item: typeof a, yes: boolean) => report([{ target: item.canvas, isIntersecting: yes }]);
      const hidden = (value: boolean) => {
        Object.defineProperty(document, "hidden", { configurable: true, value });
        document.dispatchEvent(new Event("visibilitychange"));
      };
      const pending = () => {
        jest.advanceTimersByTime(100);
        return frames.size;
      };
      cleanups.push(loop.add(a), loop.add(b));
      expect(pending()).toBe(0);
      draws.length = 0;
      show(a, true);
      show(b, true);
      show(b, false);
      expect(pending()).toBe(1);
      const callback = frames.get(id);
      frames.clear();
      callback?.(performance.now() + interval);
      expect(draws).toEqual([a]);
      hidden(true);
      expect(pending()).toBe(0);
      hidden(false);
      expect(pending()).toBe(1);
      media.matches = true;
      media.dispatchEvent(new Event("change"));
      expect(pending()).toBe(0);
      expect(draws.slice(-2)).toEqual([a, b]);
      media.matches = false;
      media.dispatchEvent(new Event("change"));
      expect(pending()).toBe(1);
      show(a, false);
      expect(pending()).toBe(0);
      show(b, true);
      expect(pending()).toBe(1);
      for (const stop of cleanups) stop();
      expect(disconnected).toBe(true);
      show(a, true);
      expect(pending()).toBe(0);
    } finally {
      for (const stop of cleanups) stop();
      Reflect.deleteProperty(document, "hidden");
      for (const [name, desc] of saved) {
        if (desc) Object.defineProperty(globalThis, name, desc);
        else Reflect.deleteProperty(globalThis, name);
      }
      jest.useRealTimers();
    }
  });
}
