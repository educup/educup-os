import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ErrorBoundary } from "@agenteschat/client/lib/error-boundary";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PagePart } from "@/components/PagePart";
import { createVersionWatch, resetVersionReload, startVersionWatch } from "@/lib/app-version";
import { lazyDialog } from "@/lib/lazy-dialog";

/* A section of the settings, an agent's tab: its code comes when it opens, and with no connection, or gone in a deploy,
   it doesn't. */

let errors: ReturnType<typeof spyOn>;
beforeEach(() => {
  errors = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  errors.mockRestore();
  startVersionWatch(createVersionWatch({ loaded: null, fetchHtml: async () => "", onStale: () => {} }));
  resetVersionReload();
  sessionStorage.clear();
});

const settle = () => act(() => new Promise((r) => setTimeout(r, 5)));
/** A part whose file loads or not, as `there` says, and how often it was asked for. */
function part(name: string) {
  const file = { there: false, asked: 0 };
  const Part = lazyDialog(async () => {
    file.asked += 1;
    if (!file.there) throw new TypeError(`Failed to fetch dynamically imported module: /assets/${name}-x.js`);
    return () => <p>{name}</p>;
  });
  return { file, Part };
}
const retry = () => act(async () => void fireEvent.click(screen.getByRole("button")));

/** A page with a list that stays, and one of its parts open. */
function Page({ open, parts }: { open: string; parts: Record<string, React.ReactNode> }) {
  return (
    <ErrorBoundary fallback={() => <p>the whole page broke</p>}>
      <nav>the list</nav>
      <PagePart part={open} fallback={<p>loading</p>}>
        {parts[open]}
      </PagePart>
    </ErrorBoundary>
  );
}

describe("a part whose code doesn't load", () => {
  test("says so in its own place, asked for once and not without end; Try again brings it", async () => {
    const { file, Part } = part("about");
    const { container } = render(<Page open="about" parts={{ about: <Part /> }} />);
    await settle();
    expect(container.textContent).toContain("the list");
    expect(container.querySelector(".error-state")).toBeTruthy();
    await settle();
    expect(file.asked).toBe(1);
    // Still no connection: the error stays, with its way out.
    await retry();
    await settle();
    expect(file.asked).toBe(2);
    expect(container.querySelector(".error-state")).toBeTruthy();
    file.there = true;
    await retry();
    await settle();
    expect(container.textContent).toBe("the listabout");
  });

  test("with two files missing, one press brings both", async () => {
    const one = part("one");
    const two = part("two");
    const both = (
      <>
        <one.Part />
        <two.Part />
      </>
    );
    const { container } = render(<Page open="tab" parts={{ tab: both }} />);
    await settle();
    one.file.there = two.file.there = true;
    await retry();
    await settle();
    expect(container.textContent).toBe("the listonetwo");
  });

  test("comes by itself once the network is back", async () => {
    const { file, Part } = part("about");
    const { container } = render(<Page open="about" parts={{ about: <Part /> }} />);
    await settle();
    file.there = true;
    await act(async () => void window.dispatchEvent(new Event("online")));
    await settle();
    expect(container.textContent).toBe("the listabout");
  });

  test("another part opens as always, and the first is asked for again when it is opened again", async () => {
    const { file, Part } = part("about");
    const parts = { about: <Part />, general: <p>general</p> };
    const { container, rerender } = render(<Page open="about" parts={parts} />);
    await settle();
    rerender(<Page open="general" parts={parts} />);
    await settle();
    expect(container.textContent).toBe("the listgeneral");
    file.there = true;
    rerender(<Page open="about" parts={parts} />);
    await settle();
    expect(container.textContent).toBe("the listabout");
  });

  test("after a deploy, Try again moves to the new version", async () => {
    const reload = spyOn(window.location, "reload").mockImplementation(() => {});
    try {
      const html = (entry: string) => `<script type="module" src="/assets/${entry}.js"></script>`;
      startVersionWatch(
        createVersionWatch({
          loaded: "/assets/index-old.js",
          fetchHtml: async () => html("index-new"),
          onStale: () => {},
        }),
      );
      const { file, Part } = part("about");
      const { container } = render(<Page open="about" parts={{ about: <Part /> }} />);
      await settle();
      await retry();
      await settle();
      expect(reload).toHaveBeenCalledTimes(1);
      // On its way to the new version it is loading, and nothing gone is asked for again.
      expect(container.textContent).toBe("the listloading");
      expect(file.asked).toBe(1);
    } finally {
      reload.mockRestore();
    }
  });

  test("a part that breaks while drawing is still the whole page's crash", async () => {
    const Broken = lazyDialog(async () => () => {
      throw new Error("a bug");
    });
    const { container } = render(<Page open="about" parts={{ about: <Broken /> }} />);
    await settle();
    expect(container.textContent).toBe("the whole page broke");
  });
});

test("the settings and an agent's page open their parts inside one, never in a bare Suspense", () => {
  for (const page of ["SettingsPage", "AgentPage"]) {
    const code = readFileSync(join(import.meta.dir, `../src/pages/${page}.tsx`), "utf8");
    expect({ page, part: code.includes("<PagePart part="), bare: code.includes("Suspense") }).toEqual({
      page,
      part: true,
      bare: false,
    });
  }
});

test("no tab of an agent's page, the right hand's too, is drawn outside one: the whole app would wait for its code", () => {
  const source = (path: string) => readFileSync(join(import.meta.dir, "../src/pages", path), "utf8");
  const tabs = [...source("agent/tab-code.ts").matchAll(/export const (\w+) = lazyDialog\(/g)].map((m) => m[1]);
  expect(tabs.length).toBeGreaterThan(5);
  const outside = source("AgentPage.tsx").replaceAll(/<PagePart[\s\S]*?<\/PagePart>/g, "");
  expect(tabs.filter((name) => new RegExp(`<${name}\\b`).test(outside))).toEqual([]);
});
