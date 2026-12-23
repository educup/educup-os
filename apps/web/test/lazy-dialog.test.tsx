import { afterEach, expect, jest, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ErrorBoundary } from "@agenteschat/client/lib/error-boundary";
import { act, cleanup, render } from "@testing-library/react";
import { Suspense, startTransition, useState } from "react";
import { createRoot } from "react-dom/client";
import { lazyDialog, preloadDialogs } from "@/lib/lazy-dialog";
import { createToastStore, ToastProvider } from "@/lib/toast";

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

test("what is typed in a part stays when it is drawn again, whenever its code came", async () => {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const acts = env.IS_REACT_ACT_ENVIRONMENT;
  // As in the browser: with `act`, React never goes on with a page change where it stopped for the code.
  env.IS_REACT_ACT_ENVIRONMENT = false;
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  try {
    for (const change of [startTransition, (run: () => void) => run()]) {
      const Part = lazyDialog(async () => ({ n }: { n: number }) => <input data-n={n} />);
      let draw = (_: number) => {};
      const Page = () => {
        const [n, set] = useState(0);
        draw = set;
        return <Suspense fallback={null}>{n > 0 && <Part n={n} />}</Suspense>;
      };
      const host = document.createElement("div");
      const root = createRoot(host);
      const input = () => host.querySelector("input");
      const drawn = async (n: number) => {
        for (let i = 0; i < 100 && input()?.dataset.n !== String(n); i++) await wait(10);
      };
      root.render(<Page />);
      await wait(20);
      change(() => draw(1));
      await drawn(1);
      const typedIn = input();
      draw(2);
      await drawn(2);
      expect(input()?.dataset.n).toBe("2");
      expect(input()).toBe(typedIn);
      root.unmount();
    }
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = acts;
  }
});

/* No connection, or a deploy in between: the file of a dialog nobody opened yet doesn't come. */
function opener(kind: "stays" | "goes") {
  const file = { there: false, asked: 0 };
  const said: string[] = [];
  const Late = lazyDialog(async () => {
    file.asked += 1;
    if (!file.there) throw new TypeError("Failed to fetch dynamically imported module: /assets/Late-x.js");
    return ({ open = true }: { open?: boolean; onClose?: () => void; onOpenChange?: (open: boolean) => void }) =>
      open ? <p>the dialog</p> : null;
  });
  const store = createToastStore();
  store.subscribe(() => {
    const last = store.get().at(-1);
    if (last && !last.leaving && !said.includes(`${last.id} ${last.text}`)) said.push(`${last.id} ${last.text}`);
  });
  function Page() {
    const [open, setOpen] = useState(false);
    const [mounted, setMounted] = useState(false);
    return (
      <ToastProvider store={store} closeLabel="close">
        <ErrorBoundary fallback={() => <p>the whole page broke</p>}>
          <button
            type="button"
            onClick={() => {
              setOpen(true);
              setMounted(true);
            }}
          >
            open
          </button>
          <Suspense fallback={null}>
            {kind === "stays"
              ? mounted && <Late open={open} onOpenChange={setOpen} />
              : open && <Late onClose={() => setOpen(false)} />}
          </Suspense>
        </ErrorBoundary>
      </ToastProvider>
    );
  }
  return { Page, file, said };
}

for (const kind of ["stays", "goes"] as const)
  test(`a dialog whose file doesn't load says so and leaves the page as it was; the next press asks again (${kind})`, async () => {
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      const { Page, file, said } = opener(kind);
      const { container, getByText } = render(<Page />);
      const press = async () => {
        await act(async () => getByText("open").click());
        await act(() => new Promise((r) => setTimeout(r, 5)));
      };
      await press();
      expect(container.textContent).toContain("open");
      expect(container.textContent).not.toContain("broke");
      expect(file.asked).toBe(1);
      expect(said).toHaveLength(1);
      await press();
      expect(file.asked).toBe(2);
      expect(said).toHaveLength(2);
      file.there = true;
      await press();
      expect(container.textContent).toContain("the dialog");
      expect(said).toHaveLength(2);
    } finally {
      errors.mockRestore();
    }
  });

test("a dialog that breaks while drawing is still the page's crash, with its report", async () => {
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    const Broken = lazyDialog(async () => (_: { onClose: () => void }) => {
      throw new Error("a bug");
    });
    const { container } = render(
      <ErrorBoundary fallback={() => <p>the whole page broke</p>}>
        <Suspense fallback={null}>
          <Broken onClose={() => {}} />
        </Suspense>
      </ErrorBoundary>,
    );
    await act(() => new Promise((r) => setTimeout(r, 5)));
    expect(container.textContent).toBe("the whole page broke");
  } finally {
    errors.mockRestore();
  }
});
