import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, render } from "@testing-library/react";
import { Activity, useRef } from "react";
import { AppProviders } from "@/app/providers";
import { OrgProvider } from "@/components/org-context";
import { PanelGrip, SIDE_COLUMN_DOCK } from "@/components/PanelGrip";
import { useOverflows } from "@/hooks/useOverflows";
import { STORAGE_KEYS, storage } from "@/lib/storage";
import { createFakeApi, seedState } from "./fake-api";
import { makeServices } from "./render";

// Conversations kept behind another run every layout effect again as they show (`ConversationPool`).
const real = globalThis.ResizeObserver;
let watching = new Map<Element, () => void>();
let reads = 0;

beforeEach(() => {
  watching = new Map();
  reads = 0;
  globalThis.ResizeObserver = class {
    #mine = new Set<Element>();
    constructor(private readonly told: ResizeObserverCallback) {}
    observe(el: Element) {
      this.#mine.add(el);
      watching.set(el, () => this.told([{ target: el } as ResizeObserverEntry], this as never));
    }
    unobserve(el: Element) {
      this.#mine.delete(el);
      watching.delete(el);
    }
    disconnect() {
      for (const el of this.#mine) watching.delete(el);
      this.#mine.clear();
    }
  } as unknown as typeof ResizeObserver;
});
afterEach(() => {
  cleanup();
  globalThis.ResizeObserver = real;
});

/** The browser's own layout: every element watched hears the size it has now. */
const frame = () =>
  act(async () => {
    for (const tell of [...watching.values()]) tell();
  });

describe("the right column's width, from one conversation to another", () => {
  const PROP = SIDE_COLUMN_DOCK.prop;
  const setup = () => {
    const state = seedState();
    const me = state.me;
    const org = me?.organizations[0];
    if (!me || !org) throw new Error("no workspace");
    storage.set(`${STORAGE_KEYS.sideColumnWidth}.${me.user.id}.${org.id}`, "400");
    const size = { work: 1200 };
    const work = document.createElement("div");
    const panel = document.createElement("div");
    panel.className = "members-side";
    work.append(panel);
    document.body.append(work);
    Object.defineProperty(work, "clientWidth", {
      get: () => {
        reads += 1;
        return size.work;
      },
    });
    panel.getBoundingClientRect = () => {
      reads += 1;
      return { width: Number.parseFloat(work.style.getPropertyValue(PROP)) || 300 } as DOMRect;
    };
    const services = makeServices(createFakeApi(state));
    const grip = <PanelGrip work={work} dock={SIDE_COLUMN_DOCK} label="Largura" hint="Arraste" />;
    const app = (shown: "a" | "b" | "new" | null) => (
      <AppProviders services={services}>
        <OrgProvider me={me} org={org}>
          <Activity mode={shown === "a" ? "visible" : "hidden"}>{grip}</Activity>
          <Activity mode={shown === "b" ? "visible" : "hidden"}>{grip}</Activity>
          {shown === "new" && grip}
        </OrgProvider>
      </AppProviders>
    );
    return { app, size, work };
  };

  test("the work area keeps the width all along, nothing is asked of the page, and it goes with the last grip", async () => {
    const { app, work } = setup();
    const view = render(app("a"));
    await act(async () => view.rerender(app("b")));
    await frame();
    expect(work.style.getPropertyValue(PROP)).toBe("400px");
    const written: MutationRecord[] = [];
    const watch = new MutationObserver((records) => written.push(...records));
    watch.observe(work, { attributes: true });
    reads = 0;
    await act(async () => view.rerender(app("a")));
    expect(reads).toBe(0);
    await act(async () => view.rerender(app("b")));
    expect(reads).toBe(0);
    // One mounted anew (a channel's column is, each time it shows) takes the last one's too.
    await act(async () => view.rerender(app("new")));
    expect(reads).toBe(0);
    expect(document.querySelector('[role="separator"]')?.getAttribute("aria-valuemax")).toBe("480");
    await act(async () => view.rerender(app("b")));
    await frame();
    expect(written).toHaveLength(0);
    watch.disconnect();
    expect(work.style.getPropertyValue(PROP)).toBe("400px");
    await act(async () => view.rerender(app(null)));
    expect(work.style.getPropertyValue(PROP)).toBe("");
    work.remove();
  });

  test("the first one ever asks nothing of the page as it comes either, its width and bounds in before the frame", async () => {
    const { app, size, work } = setup();
    size.work = 740;
    reads = 0;
    const asked: number[] = [];
    // What is asked while React puts it on the page, before the browser lays anything out.
    const watch = new MutationObserver(() => asked.push(reads));
    watch.observe(work, { attributes: true });
    const view = render(app("a"));
    await act(async () => {});
    expect(asked[0]).toBe(0);
    await frame();
    expect(work.style.getPropertyValue(PROP)).toBe("320px");
    const handle = view.container.querySelector('[role="separator"]');
    expect(handle?.getAttribute("aria-valuemax")).toBe("320");
    expect(handle?.getAttribute("aria-valuenow")).toBe("320");
    watch.disconnect();
    work.remove();
  });

  test("a work area that got narrower meanwhile gives the column less before the frame is drawn", async () => {
    const { app, size, work } = setup();
    const view = render(app("a"));
    await act(async () => view.rerender(app(null)));
    size.work = 740;
    await act(async () => view.rerender(app("a")));
    await frame();
    // The conversation keeps its 420 beside it.
    expect(work.style.getPropertyValue(PROP)).toBe("320px");
    const handle = view.container.querySelector('[role="separator"]');
    expect(handle?.getAttribute("aria-valuemax")).toBe("320");
    expect(handle?.getAttribute("aria-valuenow")).toBe("320");
    work.remove();
  });
});

test("a cut message shown again keeps its answer without a read, and a wider page still opens it", async () => {
  let height = 900;
  function Body() {
    const box = useRef<HTMLDivElement | null>(null);
    const cut = useOverflows(box, true, 600, 500);
    return (
      <div
        ref={(el) => {
          box.current = el;
          if (el)
            Object.defineProperty(el, "scrollHeight", {
              configurable: true,
              get: () => {
                reads += 1;
                return height;
              },
            });
        }}
        data-cut={cut}
      >
        <p>Palavras</p>
      </div>
    );
  }
  const pane = (mode: "visible" | "hidden") => (
    <Activity mode={mode}>
      <Body />
    </Activity>
  );
  const view = render(pane("visible"));
  const box = view.container.querySelector("[data-cut]") as HTMLElement;
  expect(box.dataset.cut).toBe("true");
  await act(async () => view.rerender(pane("hidden")));
  reads = 0;
  await act(async () => view.rerender(pane("visible")));
  expect(reads).toBe(0);
  expect(box.dataset.cut).toBe("true");
  height = 400;
  await frame();
  expect(box.dataset.cut).toBe("false");
});
