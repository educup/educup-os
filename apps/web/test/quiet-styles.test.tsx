import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, cleanup, render } from "@testing-library/react";
import { Suspense } from "react";
import { lazyDialog, preloadDialogs } from "@/lib/lazy-dialog";
import { quietly, stylesAsked } from "@/lib/quiet-styles";
import { tellStyles } from "../vite-quiet-styles";

afterEach(() => {
  cleanup();
  document.head.innerHTML = "";
  jest.useRealTimers();
});

const href = (name: string) => new URL(`/assets/${name}.css`, location.href).href;
/** What the bundler's loader does for a part's stylesheets: a link for each not there yet, then it says so. */
function part(...names: string[]) {
  for (const name of names) {
    if ([...document.querySelectorAll("link")].some((link) => link.href === href(name))) continue;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href(name);
    document.head.append(link);
  }
  stylesAsked(names.map(href));
}
const isOn = (name: string) => {
  const links = [...document.querySelectorAll("link")].filter((link) => link.href === href(name));
  expect(links).toHaveLength(1);
  return links[0]?.media !== "not all";
};

test("a part loaded ahead keeps its stylesheets off until it is shown; any other part's are on", () => {
  const ahead = quietly(() => part("a1", "a2"));
  part("a3");
  expect([isOn("a1"), isOn("a2"), isOn("a3")]).toEqual([false, false, true]);
  ahead.show();
  expect([isOn("a1"), isOn("a2")]).toEqual([true, true]);
});

test("one the page already uses is never turned off, by whichever part it came first", () => {
  part("b1");
  quietly(() => part("b1", "b2"));
  expect([isOn("b1"), isOn("b2")]).toEqual([true, false]);
});

test("a page that comes with one kept off turns it on, and leaves the others", () => {
  quietly(() => part("c1", "c2"));
  part("c2", "c3");
  expect([isOn("c1"), isOn("c2"), isOn("c3")]).toEqual([false, true, true]);
});

test("two loaded ahead that share one: showing either turns it on", () => {
  quietly(() => part("d1", "d2"));
  const second = quietly(() => part("d2", "d3"));
  second.show();
  expect([isOn("d1"), isOn("d2"), isOn("d3")]).toEqual([false, true, true]);
});

test("a load that fails at once leaves the next part's on", () => {
  expect(() =>
    quietly(() => {
      throw new Error("no");
    }),
  ).toThrow("no");
  part("e1");
  expect(isOn("e1")).toBe(true);
});

test("a dialog that came while idle has its styles on as it is first drawn", async () => {
  jest.useFakeTimers();
  const schedule = spyOn(window, "setTimeout").mockImplementation(globalThis.setTimeout as typeof window.setTimeout);
  let drawnWith: boolean | null = null;
  const Quiet = lazyDialog(async () => {
    part("f1");
    return () => {
      drawnWith ??= isOn("f1");
      return <span>Open</span>;
    };
  }, "idle");
  try {
    preloadDialogs();
    jest.advanceTimersByTime(9000);
    expect(isOn("f1")).toBe(false);
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <Quiet />
        </Suspense>,
      );
    });
    expect(document.body.textContent).toContain("Open");
    expect(drawnWith as boolean | null).toBe(true);
  } finally {
    schedule.mockRestore();
  }
});

/** This DOM says of every stylesheet, as it goes in, that it didn't load: only what a test says of one counts. */
let saying = false;
const unsaid = (e: Event) => {
  if (!saying && e.target instanceof HTMLLinkElement) e.stopImmediatePropagation();
};
beforeEach(() => document.addEventListener("error", unsaid, true));
afterEach(() => document.removeEventListener("error", unsaid, true));
/** The browser's word on a stylesheet's link. */
const says = (name: string, what: "load" | "error") => {
  const link = [...document.querySelectorAll("link")].find((l) => l.href === href(name));
  saying = true;
  link?.dispatchEvent(new Event(what));
  saying = false;
  return link;
};

test("a stylesheet that didn't load comes again with the next part that needs it, in its place, and on", async () => {
  quietly(() => part("g1"));
  part("g2");
  const broken = says("g1", "error");
  // The bundler asks for each file once: it adds no other link.
  let ready = false;
  const asked = Promise.resolve(stylesAsked([href("g1")])).then(() => {
    ready = true;
  });
  const [again, after] = [...document.querySelectorAll("link")];
  expect(again).not.toBe(broken);
  expect([again?.href, after?.href]).toEqual([href("g1"), href("g2")]);
  expect(isOn("g1")).toBe(true);
  await Promise.resolve();
  expect(ready).toBe(false);
  says("g1", "load");
  await asked;
  // Here now: nothing more to wait for, nor to add.
  stylesAsked([href("g1")]);
  expect(document.querySelector("link")).toBe(again as HTMLLinkElement);
});

test("one that fails again says so to the part, which isn't shown without its styles", async () => {
  part("h1");
  says("h1", "error");
  const asked = stylesAsked([href("h1")]);
  says("h1", "error");
  const refused = await Promise.resolve(asked).then(
    () => null,
    (error: Error) => error.message,
  );
  expect(refused).toContain("h1.css");
});

test("as built, a part waits for the styles that come again with it", async () => {
  const helper =
    'const assetsURL = (dep) => dep;const isCssPreloadUrl = (url) => url.pathname.endsWith(".css");export const __vitePreload = (part) => part()';
  const file = join(tmpdir(), `quiet-styles-${process.pid}.mjs`);
  await Bun.write(file, tellStyles(helper));
  const page = globalThis as unknown as Pick<Window, "__agentesStyles">;
  const told = page.__agentesStyles;
  let come = () => {};
  const seen: string[][] = [];
  page.__agentesStyles = (hrefs) => {
    seen.push([...hrefs]);
    return new Promise<void>((ok) => {
      come = ok;
    });
  };
  try {
    const { __vitePreload } = await import(file);
    let part: string | null = null;
    const asked = __vitePreload(async () => "part", ["https://example.com/a.js", "https://example.com/a.css"]).then(
      (loaded: string) => {
        part = loaded;
      },
    );
    await Bun.sleep(0);
    expect(seen).toEqual([["https://example.com/a.css"]]);
    expect(part).toBeNull();
    come();
    await asked;
    expect(part as string | null).toBe("part");
  } finally {
    page.__agentesStyles = told;
    await Bun.file(file).delete();
  }
});

test("the bundler's loader is wrapped, or the build stops when it is no longer as it was", () => {
  const helper = "const assetsURL = f;const isCssPreloadUrl = g;export const __vitePreload = function preload() {}";
  const told = tellStyles(helper);
  expect(told).toContain("const loadPart = function preload() {}");
  expect(told.match(/export const/g)).toHaveLength(1);
  expect(() => tellStyles("export const somethingElse = 1")).toThrow("not as it was");
});
