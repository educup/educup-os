/**
 * A canvas on a page whose animation frames run by hand, for tests of drawing loops: `frames(ms)` runs that long
 * of a 60 Hz screen (`performance.now()` follows), the canvas's 2D context counts what it draws and keeps the last
 * frame (`image`), the intersection observer's answer is the test's (`onScreen`), and `resize` gives the canvas's
 * parent a new size as a resize observer would see it. With `reduced`, `matchMedia` says the person asked for
 * reduced motion; `motion` switches that while the page is open. Needs the DOM (`setupDom`); `close` puts
 * everything back.
 */
import { spyOn } from "bun:test";
import { sleeper } from "../src/frame-clock";

export function canvasPage({ width, height, reduced = false }: { width: number; height: number; reduced?: boolean }) {
  let size = { width, height };
  let clock = 0;
  let queue: FrameRequestCallback[] = [];
  // The clock's sleeps between frames, by when they end.
  let sleeps: { id: number; at: number; wake: () => void }[] = [];
  let slept = 0;
  const { set, clear } = sleeper;
  sleeper.set = (wake, ms) => {
    sleeps.push({ id: ++slept, at: clock + ms, wake });
    return slept as unknown as ReturnType<typeof setTimeout>;
  };
  sleeper.clear = (id) => {
    sleeps = sleeps.filter((s) => s.id !== (id as unknown as number));
  };
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = {
    requestAnimationFrame: g.requestAnimationFrame,
    cancelAnimationFrame: g.cancelAnimationFrame,
    IntersectionObserver: g.IntersectionObserver,
    ResizeObserver: g.ResizeObserver,
  };
  let seen: ((entries: { isIntersecting: boolean }[]) => void) | null = null;
  const resized: (() => void)[] = [];
  g.requestAnimationFrame = (cb: FrameRequestCallback) => queue.push(cb);
  g.cancelAnimationFrame = () => {
    queue = [];
  };
  g.IntersectionObserver = class {
    constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
      seen = cb;
    }
    observe() {}
    disconnect() {}
  };
  g.ResizeObserver = class {
    constructor(cb: () => void) {
      resized.push(cb);
    }
    observe() {}
    disconnect() {}
  };
  const now = spyOn(performance, "now").mockImplementation(() => clock);
  let still = reduced;
  const heard = new Set<() => void>();
  const media = spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        get matches() {
          return still && query.includes("reduce");
        },
        addEventListener: (_: string, cb: () => void) => heard.add(cb),
        removeEventListener: (_: string, cb: () => void) => heard.delete(cb),
      }) as unknown as MediaQueryList,
  );
  const host = document.createElement("div");
  const canvas = document.createElement("canvas");
  host.append(canvas);
  document.body.append(host);
  host.getBoundingClientRect = () =>
    ({ x: 0, y: 0, left: 0, top: 0, right: size.width, bottom: size.height, ...size }) as DOMRect;
  Object.defineProperty(canvas, "offsetParent", { get: () => host });
  let draws = 0;
  let woke = 0;
  let last: ImageData | null = null;
  canvas.getContext = (() => ({
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    putImageData: (image: ImageData) => {
      draws++;
      last = image;
    },
  })) as unknown as typeof canvas.getContext;
  return {
    canvas,
    host,
    /** Frames drawn on the canvas so far. */
    draws: () => draws,
    /** The last frame drawn: one RGBA pixel (`pixelOf`) per sky pixel, row by row. */
    image: () => (last ? { pixels: new Uint32Array(last.data.buffer.slice(0)), w: last.width, h: last.height } : null),
    /** The canvas's parent takes a new size (CSS pixels). */
    resize(w: number, h: number) {
      size = { width: w, height: h };
      for (const cb of resized) cb();
    },
    /** The clock, in ms since the page opened. */
    now: () => clock,
    /** Frames asked for and not run yet, a sleep that ends in one included. */
    pending: () => queue.length + sleeps.length,
    /** Frames run so far that something had asked for: how often the page woke. */
    woke: () => woke,
    /** Runs `ms` of a 60 Hz screen. */
    frames(ms: number) {
      for (const end = clock + ms; clock < end; ) {
        clock += 1000 / 60;
        // The sleeps that ended since the last frame ask for this one.
        const over = sleeps.filter((s) => s.at <= clock - 1);
        sleeps = sleeps.filter((s) => !over.includes(s));
        for (const s of over) s.wake();
        const due = queue;
        queue = [];
        if (due.length) woke++;
        for (const cb of due) cb(clock);
      }
    },
    /** One intersection observer call: its answers, oldest first (a browser gives several when they pile up). */
    onScreen: (...on: boolean[]) => seen?.(on.map((isIntersecting) => ({ isIntersecting }))),
    /** The person turns reduced motion on or off while the page is open: the query's listeners hear it. */
    motion(on: boolean) {
      still = on;
      for (const cb of heard) cb();
    },
    /** How many listen to the reduced-motion query now. */
    listening: () => heard.size,
    close() {
      host.remove();
      now.mockRestore();
      media.mockRestore();
      Object.assign(g, saved);
      sleeper.set = set;
      sleeper.clear = clear;
    },
  };
}
