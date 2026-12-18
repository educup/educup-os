import { expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";
import { observeMessage } from "@/components/message-exposure";

setupDom();

test("message reads share observation and only remeasure visible rows of the scrolling panel", async () => {
  const original = globalThis.IntersectionObserver;
  const focus = spyOn(document, "hasFocus").mockReturnValue(true);
  const observed = new Set<Element>();
  let created = 0;
  let calls = 0;
  let disconnected = 0;
  let emit!: (entries: Partial<IntersectionObserverEntry>[]) => void;
  globalThis.IntersectionObserver = class {
    constructor(cb: IntersectionObserverCallback) {
      created++;
      emit = (entries) => cb(entries as IntersectionObserverEntry[], this as never);
    }
    observe(row: Element) {
      observed.add(row);
      calls++;
    }
    unobserve(row: Element) {
      observed.delete(row);
    }
    disconnect() {
      disconnected++;
    }
  } as unknown as typeof IntersectionObserver;
  const panel = document.createElement("div");
  const other = document.createElement("div");
  document.body.append(panel, other);
  const reads: number[] = [];
  const clean: (() => void)[] = [];
  try {
    const rows = Array.from({ length: 1000 }, (_, i) => {
      const row = document.createElement("div");
      (i === 1 ? other : panel).append(row);
      clean.push(observeMessage(row, () => reads.push(i)));
      return row;
    });
    expect(created).toBe(1);
    expect(observed.size).toBe(1000);
    const entry = (i: number, bottom = 100) => ({
      target: rows[i],
      isIntersecting: true,
      boundingClientRect: new DOMRect(0, 0, 100, 100),
      intersectionRect: new DOMRect(0, 0, 100, bottom),
    });
    emit([entry(0), entry(1), entry(2, 60), entry(3)]);
    window.dispatchEvent(new Event("blur"));
    calls = 0;
    window.dispatchEvent(new Event("focus"));
    expect(calls).toBe(4);
    emit([entry(0), entry(1), entry(2, 60), entry(3)]);
    clean.splice(3, 1)[0]?.();
    calls = 0;
    panel.dispatchEvent(new Event("scroll"));
    expect(calls).toBe(2);
    emit([entry(2, 60)]);
    await Bun.sleep(850);
    expect(reads).toEqual([1]);
  } finally {
    for (const stop of clean) stop();
    panel.remove();
    other.remove();
    globalThis.IntersectionObserver = original;
    focus.mockRestore();
  }
  expect(disconnected).toBe(1);
  expect(observed.size).toBe(0);
});
