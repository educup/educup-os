type Watch = { read: () => void; timer?: number };

// Each webview has its own document. Only intersecting rows need a fresh
// measurement when scrolling changes the visible bottom of a tall message.
const rows = new Map<Element, Watch>();
const visible = new Set<Element>();
let observer: IntersectionObserver | undefined;

function cancel(watch: Watch) {
  if (watch.timer !== undefined) window.clearTimeout(watch.timer);
  watch.timer = undefined;
}

function measure(entries: IntersectionObserverEntry[]) {
  for (const entry of entries) {
    const row = entry.target;
    const watch = rows.get(row);
    if (!watch) continue;
    cancel(watch);
    if (!entry.isIntersecting) {
      visible.delete(row);
      continue;
    }
    visible.add(row);
    if (
      document.hidden ||
      !document.hasFocus() ||
      entry.intersectionRect.height <
        Math.min(entry.boundingClientRect.height / 2, (entry.rootBounds?.height ?? window.innerHeight) / 2) ||
      entry.intersectionRect.bottom + 1 < entry.boundingClientRect.bottom
    )
      continue;
    watch.timer = window.setTimeout(() => {
      watch.timer = undefined;
      if (!document.hidden && document.hasFocus() && row.isConnected && rows.get(row) === watch) watch.read();
    }, 800);
  }
}

function clearTimers() {
  for (const row of visible) {
    const watch = rows.get(row);
    if (watch) cancel(watch);
  }
}

function refresh(event: Event) {
  if (!observer) return;
  const target = event.target;
  for (const row of visible) {
    if (event.type === "scroll" && target instanceof Element && !target.contains(row)) continue;
    const watch = rows.get(row);
    if (!watch) continue;
    cancel(watch);
    if (document.hidden || !document.hasFocus()) continue;
    observer.unobserve(row);
    observer.observe(row);
  }
}

export function observeMessage(row: Element, read: () => void) {
  if (!observer) {
    observer = new IntersectionObserver(measure, { threshold: [0, 1] });
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("blur", clearTimers);
    document.addEventListener("scroll", refresh, true);
  }
  const watch = { read };
  rows.set(row, watch);
  observer.observe(row);
  return () => {
    cancel(watch);
    visible.delete(row);
    rows.delete(row);
    observer?.unobserve(row);
    if (rows.size) return;
    observer?.disconnect();
    observer = undefined;
    document.removeEventListener("visibilitychange", refresh);
    window.removeEventListener("focus", refresh);
    window.removeEventListener("blur", clearTimers);
    document.removeEventListener("scroll", refresh, true);
  };
}
