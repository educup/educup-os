import { afterEach, expect, jest, spyOn, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { act, cleanup, render } from "@testing-library/react";
import { setWindowSeen, useNow, watchSight } from "../src";

afterEach(() => {
  cleanup();
  jest.useRealTimers();
  Reflect.deleteProperty(document, "hidden");
});

// Fake timers: on a busy runner a real 10 ms interval fires an unknown number of times, or none, between two looks.
// The clock moves with them, and each millisecond is its own act, so React doesn't fold the ticks into one draw.
const wait = async (ms: number) => {
  for (let i = 0; i < ms; i++)
    await act(() => {
      jest.setSystemTime(Date.now() + 1);
      jest.advanceTimersByTime(1);
    });
};

test("a clock doesn't move while the page is hidden, and reads the time again once it shows", async () => {
  let draws = 0;
  function Clock() {
    useNow(10);
    draws++;
    return null;
  }
  jest.useFakeTimers();
  Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
  render(<Clock />);
  const first = draws;
  await wait(80);
  expect(draws).toBe(first);
  Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(draws).toBe(first + 1);
  await wait(80);
  expect(draws).toBeGreaterThan(first + 2);
});

test("one timer per pace, none hidden or after the last clock leaves", () => {
  jest.useFakeTimers();
  let hidden = false;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  function Clock({ ms }: { ms: number | false }) {
    return <span>{useNow(ms)}</span>;
  }
  const clocks = Array.from({ length: 100 }, (_, i) => String(i)).map((id) => <Clock key={id} ms={1000} />);
  const view = render(clocks);
  expect(jest.getTimerCount()).toBe(1);
  // A visible event can arrive without a preceding hidden event.
  jest.setSystemTime(Date.now() + 301_000);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(view.container.firstElementChild?.textContent).toBe(String(Date.now()));
  expect(jest.getTimerCount()).toBe(1);
  view.rerender(
    <>
      {clocks}
      <Clock ms={30000} />
    </>,
  );
  expect(jest.getTimerCount()).toBe(2);
  hidden = true;
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(jest.getTimerCount()).toBe(0);
  jest.setSystemTime(Date.now() + 60000);
  hidden = false;
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(view.container.lastElementChild?.textContent).toBe(String(Date.now()));
  expect(jest.getTimerCount()).toBe(2);
  view.rerender(<Clock ms={false} />);
  expect(jest.getTimerCount()).toBe(0);
  view.unmount();
});

test("a covered WebView pauses even when document.hidden stays false", () => {
  jest.useFakeTimers();
  const focus = spyOn(document, "hasFocus").mockReturnValue(false);
  const stop = watchSight();
  try {
    const baseline = jest.getTimerCount();
    function Clock() {
      return <span>{useNow(1000)}</span>;
    }
    const view = render(<Clock />);
    expect(jest.getTimerCount()).toBe(baseline + 1);
    act(() => setWindowSeen(false));
    expect(jest.getTimerCount()).toBe(baseline);
    jest.setSystemTime(Date.now() + 5000);
    act(() => setWindowSeen(true));
    expect(view.container.textContent).toBe(String(Date.now()));
    expect(jest.getTimerCount()).toBe(baseline + 1);
    view.unmount();
    expect(jest.getTimerCount()).toBe(baseline);
  } finally {
    setWindowSeen(true);
    stop();
    focus.mockRestore();
  }
});
