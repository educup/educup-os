import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { useDrawnInTurn } from "@/hooks/useDrawnInTurn";
import { lazyDialog } from "@/lib/lazy-dialog";

/** What waits for the page to be idle, or for a while to go by. */
let waiting: (() => void)[] = [];
let clock = 1_000;
/** How long each row takes to be styled and laid out (ms). */
const ROW_MS = 3;
const undo: (() => void)[] = [];

beforeEach(() => {
  const g = globalThis as Record<string, unknown>;
  const was = { ask: g.requestIdleCallback, cancel: g.cancelIdleCallback, later: globalThis.setTimeout };
  const wait = (run: () => void) => {
    waiting.push(run);
    return run;
  };
  const drop = (run: unknown) => {
    waiting = waiting.filter((w) => w !== run);
  };
  g.requestIdleCallback = wait;
  g.cancelIdleCallback = drop;
  g.setTimeout = (run: () => void, ms?: number) => (ms && ms >= 100 ? wait(run) : was.later(run, ms));
  const clear = spyOn(globalThis, "clearTimeout").mockImplementation(drop as typeof clearTimeout);
  const now = spyOn(performance, "now").mockImplementation(() => clock);
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get() {
      clock += ROW_MS;
      return 50;
    },
  });
  undo.push(() => {
    Object.assign(g, { requestIdleCallback: was.ask, cancelIdleCallback: was.cancel, setTimeout: was.later });
    clear.mockRestore();
    now.mockRestore();
    if (height) Object.defineProperty(HTMLElement.prototype, "offsetHeight", height);
  });
});
afterEach(() => {
  cleanup();
  for (const back of undo.splice(0)) back();
  waiting = [];
  clock = 1_000;
});

/** The page is idle once, `ms` later. */
const idle = (ms = 0) =>
  act(() => {
    clock += ms;
    const runs = waiting;
    waiting = [];
    for (const run of runs) run();
  });

function People({ names }: { names: string[] }) {
  const list = useRef<HTMLDivElement>(null);
  useDrawnInTurn(list, ".row");
  return (
    <div ref={list}>
      {names.map((n) => (
        <div key={n} className="row">
          {n}
        </div>
      ))}
      <div className="ac-resize" />
    </div>
  );
}
const names = (n: number, of = "p") => Array.from({ length: n }, (_, i) => `${of}${i}`);
const drawn = () => [...document.querySelectorAll(".row[data-drawn]")].map((r) => r.textContent);

test("every row is drawn in the end, from the top, as many at a time as fit in a moment", () => {
  render(<People names={names(8)} />);
  // The page opens before any of them.
  expect(drawn()).toEqual([]);
  idle();
  expect(drawn()).toEqual(["p0", "p1", "p2"]);
  idle();
  expect(drawn()).toHaveLength(6);
  idle();
  expect(drawn()).toHaveLength(8);
  expect(waiting).toEqual([]);
});

test("not while the person types or scrolls, nor before the code that comes after the page", async () => {
  let come: (part: () => null) => void = () => {};
  const code = lazyDialog(() => new Promise<() => null>((ok) => (come = ok))).preload();
  render(<People names={names(3)} />);
  idle();
  expect(drawn()).toEqual([]);
  come(() => null);
  await act(async () => void (await code));
  act(() => void window.dispatchEvent(new Event("keydown")));
  idle(300);
  expect(drawn()).toEqual([]);
  act(() => void document.querySelector(".row")?.dispatchEvent(new Event("scroll")));
  idle(600);
  expect(drawn()).toEqual([]);
  idle(100);
  expect(drawn()).toHaveLength(3);
});

test("rows a filter brings are drawn too, though as many as before", () => {
  const { rerender } = render(<People names={names(2)} />);
  idle();
  expect(drawn()).toEqual(["p0", "p1"]);
  rerender(<People names={names(2, "q")} />);
  expect(drawn()).toEqual([]);
  idle();
  expect(drawn()).toEqual(["q0", "q1"]);
});

test("while the window or a panel takes another size they are skipped again, and drawn once it stays", () => {
  render(<People names={names(2)} />);
  idle();
  for (const resize of [
    () => window.dispatchEvent(new Event("resize")),
    () => document.querySelector(".ac-resize")?.dispatchEvent(new Event("pointerdown", { bubbles: true })),
  ]) {
    expect(drawn()).toHaveLength(2);
    act(() => void resize());
    expect(drawn()).toEqual([]);
    idle(100);
    expect(drawn()).toEqual([]);
    idle(700);
  }
  expect(drawn()).toHaveLength(2);
  const handle = document.querySelector<HTMLElement>(".ac-resize");
  if (handle) handle.dataset.active = "";
  act(() => void window.dispatchEvent(new Event("resize")));
  idle(5_000);
  // Held still in the middle of a drag, that isn't the size that stays.
  expect(drawn()).toEqual([]);
});

test("a list that is gone asks for nothing more", () => {
  const { unmount } = render(<People names={names(30)} />);
  idle();
  unmount();
  expect(waiting).toEqual([]);
});
