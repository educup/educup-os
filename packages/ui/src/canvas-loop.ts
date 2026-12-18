import { onSight, outOfSight } from "./sight";
import { onThemeChange } from "./theme";

/** One clock per kind of artwork. Only intersecting canvases participate in a frame. */
export function canvasLoop<T extends { canvas: HTMLCanvasElement }>(
  draw: (item: T, seconds: number) => void,
  interval: number,
  themed: boolean,
) {
  const mounted = new Map<Element, T>();
  const visible = new Set<T>();
  let observer: IntersectionObserver | undefined;
  let motion: MediaQueryList | undefined;
  let stop: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame: number | undefined;

  function reduced() {
    return (
      (motion ?? (typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : undefined))
        ?.matches === true
    );
  }
  function redraw(items: Iterable<T>) {
    const now = (typeof performance === "object" ? performance.now() : Date.now()) / 1000;
    for (const item of items) draw(item, now);
  }
  function active() {
    return visible.size > 0 && !outOfSight() && !reduced();
  }
  let last = -Infinity;
  function tick(time?: number) {
    frame = undefined;
    if (!active()) return;
    if (time === undefined || time - last >= interval) {
      last = time ?? -Infinity;
      redraw(visible);
    }
    sync();
  }
  function sync() {
    if (!active()) {
      clearTimeout(timer);
      timer = undefined;
      if (frame !== undefined && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
      frame = undefined;
      return;
    }
    if (timer !== undefined || frame !== undefined) return;
    // Fast artwork follows the display clock. Slow portraits sleep between frames.
    if (interval <= 40 && typeof requestAnimationFrame === "function") {
      frame = requestAnimationFrame(tick);
      return;
    }
    timer = setTimeout(() => {
      timer = undefined;
      if (!active()) return;
      if (typeof requestAnimationFrame === "function") frame = requestAnimationFrame(tick);
      else tick();
    }, interval);
  }
  function watch() {
    if (typeof IntersectionObserver === "function") {
      const io = new IntersectionObserver((entries) => {
        if (observer !== io) return;
        for (const entry of entries) {
          const item = mounted.get(entry.target);
          if (!item) continue;
          if (entry.isIntersecting) {
            visible.add(item);
            if (reduced()) redraw([item]);
          } else visible.delete(item);
        }
        sync();
      });
      observer = io;
    }
    const offSight = onSight(sync);
    // Standalone desktop windows may not install watchSight.
    const page = typeof document === "undefined" ? undefined : document;
    page?.addEventListener("visibilitychange", sync);
    const offTheme = themed ? onThemeChange(() => redraw(mounted.values())) : undefined;
    motion = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : undefined;
    const changed = () => {
      sync();
      if (reduced()) redraw(mounted.values());
    };
    motion?.addEventListener?.("change", changed);
    return () => {
      observer?.disconnect();
      observer = undefined;
      offSight();
      page?.removeEventListener("visibilitychange", sync);
      offTheme?.();
      motion?.removeEventListener?.("change", changed);
      motion = undefined;
    };
  }
  function add(item: T) {
    stop ??= watch();
    mounted.set(item.canvas, item);
    if (observer) observer.observe(item.canvas);
    else visible.add(item);
    redraw([item]);
    sync();
    return () => {
      if (mounted.get(item.canvas) !== item) return;
      mounted.delete(item.canvas);
      observer?.unobserve(item.canvas);
      visible.delete(item);
      sync();
      if (!mounted.size) {
        stop?.();
        stop = undefined;
      }
    };
  }
  return { add, reduced, count: () => mounted.size };
}
