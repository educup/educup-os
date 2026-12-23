import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { keys, type Me } from "@agenteschat/client";
import { QueryClient } from "@tanstack/react-query";
import { captureScreen, type KeptScreen, keepScreen, replaceKeptScreen } from "@/lib/kept-screen";
import { snapshotStore } from "@/lib/snapshot-store";
import { STORAGE_KEYS, sessionStore, storage } from "@/lib/storage";
import { OPENING_FILES } from "../vite-opening-chunks";

const PATH = "/org/o1/c/c1";
const PAGE = `<div class="shell"><nav class="sidebar__scroll"><a href="/org/o1/c/c1">general</a></nav>
  <div class="shell__pages"><main><section class="channel__messages">
    <article data-message-id="m1">Hello</article></section><textarea></textarea></main>
    <main style="display: none !important"><section class="channel__messages"><article data-message-id="x1">Other</article></section></main>
  </div></div>`;

const me = (id: string) => ({ user: { id, name: id, email: `${id}@example.com` }, organizations: [] }) as unknown as Me;
const saved = () => JSON.parse(storage.get(STORAGE_KEYS.keptScreen) ?? "null") as KeptScreen | null;
const visibility = (state: "visible" | "hidden") => {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
};
const frames = async (n: number) => {
  for (let i = 0; i < n; i++) await new Promise((done) => requestAnimationFrame(() => done(null)));
};

let root: HTMLElement;
beforeEach(() => {
  window.history.replaceState(null, "", PATH);
  document.body.innerHTML = '<div id="root"></div>';
  root = document.getElementById("root") as HTMLElement;
  root.innerHTML = PAGE;
  window.__agentesOpening = "/assets/chat.js";
});
afterEach(() => {
  window.__agentesKept?.drop();
  delete window.__agentesKept;
  delete window.__agentesOpening;
  visibility("visible");
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = "";
  window.history.replaceState(null, "", "/");
});

describe("what is kept of a conversation", () => {
  test("the page as drawn, with the typed words and without the panes behind it", () => {
    (root.querySelector("textarea") as HTMLTextAreaElement).value = "half a thought";
    const screen = captureScreen(root, "ana", "b1");
    expect(screen).toMatchObject({ owner: "ana", path: PATH, build: "b1" });
    expect(screen?.html).toContain("Hello");
    expect(screen?.html).toContain("half a thought");
    expect(screen?.html).not.toContain("Other");
    // The page itself is left as it was.
    expect(root.querySelectorAll("article")).toHaveLength(2);
    expect(root.querySelector("[data-kept-scroll]")).toBeNull();
  });

  test("a field's value never goes with it", () => {
    root.querySelector("main")?.insertAdjacentHTML("beforeend", '<input value="sk-secret">');
    expect(captureScreen(root, "ana", "b1")?.html).not.toContain("sk-secret");
  });

  test("nothing where opening it again would look otherwise", () => {
    const kept = () => captureScreen(root, "ana", "b1") !== null;
    expect(kept()).toBe(true);
    for (const address of ["/org/o1/home", "/org/o1/settings/keys", `${PATH}?thread=t1`, `${PATH}#m1`]) {
      window.history.replaceState(null, "", address);
      expect({ address, kept: kept() }).toEqual({ address, kept: false });
    }
    window.history.replaceState(null, "", PATH);
    for (const over of ['<div role="dialog"></div>', '<div role="menu"></div>', '<div class="thread-panel"></div>']) {
      document.body.insertAdjacentHTML("beforeend", over);
      expect({ over, kept: kept() }).toEqual({ over, kept: false });
      document.body.lastElementChild?.remove();
    }
    for (const inside of [
      "<iframe></iframe>",
      "<video></video>",
      '<input type="password">',
      '<p aria-busy="true"></p>',
    ]) {
      root.querySelector("main")?.insertAdjacentHTML("beforeend", inside);
      expect({ inside, kept: kept() }).toEqual({ inside, kept: false });
      root.querySelector("main")?.lastElementChild?.remove();
    }
    // Scrolled up: a conversation opens at its end.
    const list = root.querySelector(".channel__messages") as HTMLElement;
    Object.defineProperty(list, "scrollHeight", { value: 900, configurable: true });
    expect(kept()).toBe(false);
  });
});

describe("whose it is", () => {
  const signedIn = async (id: string) => {
    const qc = new QueryClient();
    keepScreen(qc, root);
    await qc.fetchQuery({ queryKey: keys.me, queryFn: async () => me(id) });
    return qc;
  };

  test("kept as the page goes out of sight, and gone once it is back in sight", async () => {
    await signedIn("ana");
    expect(saved()).toBeNull();
    visibility("hidden");
    expect(saved()?.owner).toBe("ana");
    visibility("visible");
    expect(saved()).toBeNull();
  });

  test("not on the saved snapshot's word alone: only the server says who is signed in", () => {
    const qc = new QueryClient();
    keepScreen(qc, root);
    qc.setQueryData(keys.me, me("ana"));
    visibility("hidden");
    expect(storage.get(STORAGE_KEYS.keptOwner)).toBeNull();
    expect(saved()).toBeNull();
  });

  test("signing out erases it at once, before the disk answers", async () => {
    await signedIn("ana");
    visibility("hidden");
    expect(saved()).not.toBeNull();
    const wiped = snapshotStore.remove();
    expect(saved()).toBeNull();
    expect(storage.get(STORAGE_KEYS.keptOwner)).toBeNull();
    await wiped;
    // The tab still holds the person until it leaves: it keeps nothing more of theirs.
    visibility("hidden");
    expect(saved()).toBeNull();
  });

  test("a tab still open as someone who left keeps nothing once another person signed in", async () => {
    await signedIn("ana");
    // Another tab, where the server answered with Bruno.
    storage.set(STORAGE_KEYS.keptOwner, "bruno");
    visibility("hidden");
    expect(saved()).toBeNull();
  });

  test("a tab on its way to another account keeps nothing", async () => {
    await signedIn("ana");
    sessionStore.set(STORAGE_KEYS.accountMoved, "1");
    visibility("hidden");
    expect(saved()).toBeNull();
  });

  test("a message deleted while the page is out of sight takes the picture with it", async () => {
    const qc = await signedIn("ana");
    visibility("hidden");
    expect(saved()).not.toBeNull();
    qc.setQueryData(["org", "o1", "message-deletions", "c1"], ["m1"]);
    expect(saved()).toBeNull();
  });
});

const INDEX = readFileSync(join(import.meta.dir, "../index.html"), "utf8").replace(
  OPENING_FILES,
  JSON.stringify({ shell: ["/assets/shell.js"], chat: ["/assets/chat.js"] }),
);
const BUILD = "/assets/shell.js /assets/chat.js";
const picture = (over: Partial<KeptScreen> = {}): KeptScreen => ({
  owner: "ana",
  savedAt: Date.now(),
  path: PATH,
  build: BUILD,
  width: 1280,
  height: 800,
  theme: "light",
  lang: "en",
  textSize: "md",
  style: "",
  html: PAGE,
  ...over,
});

/** index.html opened at a conversation, with this in the browser's storage. */
async function open(stored: Record<string, string>, env: { desktop?: boolean; moved?: boolean; search?: string } = {}) {
  const doc = new DOMParser().parseFromString(INDEX, "text/html");
  Object.defineProperty(doc, "readyState", { value: "interactive" });
  // The frame's own document, which this one has no window to make.
  const frame = new DOMParser().parseFromString("<!doctype html><html><head></head><body></body></html>", "text/html");
  Object.assign(frame, { open: () => {}, write: () => {}, close: () => {} });
  const create = doc.createElement.bind(doc);
  doc.createElement = ((tag: string) => {
    const el = create(tag);
    if (tag === "iframe") Object.defineProperty(el, "contentDocument", { value: frame });
    return el;
  }) as typeof doc.createElement;
  const local = new Map(Object.entries(stored));
  const win: Pick<Window, "__agentesKept"> & Record<string, unknown> = env.desktop ? { __agentesDesktop: {} } : {};
  const globals = {
    window: win,
    document: doc,
    location: {
      href: `https://app.example.com${PATH}`,
      pathname: PATH,
      search: env.search ?? "",
      hash: "",
      reload: () => {},
    },
    navigator: { languages: ["en"], language: "en" },
    localStorage: {
      getItem: (key: string) => local.get(key) ?? null,
      removeItem: (key: string) => void local.delete(key),
    },
    sessionStorage: {
      getItem: (key: string) => (env.moved && key === STORAGE_KEYS.accountMoved ? "1" : null),
      setItem: () => {},
    },
    matchMedia: () => ({ matches: false }),
    addEventListener: () => {},
    innerWidth: 1280,
    innerHeight: 800,
    performance: { mark: () => {} },
    requestAnimationFrame: () => 0,
  };
  for (const script of doc.querySelectorAll("script:not([src])"))
    new Function(...Object.keys(globals), script.textContent ?? "")(...Object.values(globals));
  for (let i = 0; i < 20; i++) await Promise.resolve();
  const box = doc.querySelector<HTMLElement>(".kept[data-shown]");
  return { doc, local, win, box, body: box ? frame.body : null };
}
const stored = (screen: KeptScreen, owner: string | null = "ana") => ({
  [STORAGE_KEYS.keptScreen]: JSON.stringify(screen),
  ...(owner ? { [STORAGE_KEYS.keptOwner]: owner } : {}),
});

describe("index.html shows it", () => {
  test("to its owner, out of reach of the keyboard and of screen readers, and once", async () => {
    const page = await open(stored(picture()));
    expect(page.body?.querySelector("#root")?.textContent).toContain("Hello");
    // Its words are in a frame of their own, never in the page.
    expect(page.doc.body.textContent).not.toContain("Hello");
    expect(page.box?.getAttribute("aria-hidden")).toBe("true");
    expect(page.box?.hasAttribute("inert") || page.box?.inert).toBe(true);
    expect(page.local.has(STORAGE_KEYS.keptScreen)).toBe(false);
  });

  test("never to anyone else, nor when nobody is signed in", async () => {
    for (const owner of ["bruno", null]) {
      const page = await open(stored(picture(), owner));
      expect({ owner, shown: page.box !== null }).toEqual({ owner, shown: false });
      // Nor does it wait for them.
      expect(page.local.has(STORAGE_KEYS.keptScreen)).toBe(false);
    }
    expect((await open(stored(picture()), { moved: true })).box).toBeNull();
  });

  test("only where it would look the same", async () => {
    for (const over of [
      { path: "/org/o1/c/c2" },
      { build: "/assets/older.js" },
      { width: 390 },
      { height: 700 },
      { theme: "dark" },
      { savedAt: Date.now() - 8 * 24 * 60 * 60 * 1000 },
    ])
      expect({ over, shown: (await open(stored(picture(over)))).box !== null }).toEqual({ over, shown: false });
    expect((await open(stored(picture()), { search: "?m=m1" })).box).toBeNull();
    // The desktop app's window has its own cover until the site's first screen.
    expect((await open(stored(picture()), { desktop: true })).box).toBeNull();
  });

  test("a damaged one is nothing, and what could run in it is taken out", async () => {
    expect((await open({ [STORAGE_KEYS.keptScreen]: "{", [STORAGE_KEYS.keptOwner]: "ana" })).box).toBeNull();
    const html = `${PAGE}<img src="x" onerror="alert(1)"><script>alert(1)</script><iframe src="/"></iframe>`;
    const { body } = await open(stored(picture({ html })));
    expect(body?.querySelector("img")?.hasAttribute("onerror")).toBe(false);
    expect(body?.querySelector("script, iframe")).toBeNull();
  });

  test("no script of index.html writes the tags the build puts its own beside", () => {
    // Vite adds the app's files at the first of each: inside a script's words, it breaks that script.
    for (const tag of ["<head>", "</head>", "<body>", "</body>"])
      expect({ tag, times: INDEX.split(tag).length - 1 }).toEqual({ tag, times: 1 });
  });

  test("it goes when the app's files don't load, so the page can say so", async () => {
    const page = await open(stored(picture()));
    const failed = (page.win as { __agentesBootFailed?: () => void }).__agentesBootFailed;
    failed?.();
    expect(page.doc.querySelector(".kept")).toBeNull();
  });
});

describe("the app takes its place", () => {
  const show = (owner = "ana") => {
    const box = document.createElement("div");
    box.className = "kept";
    document.body.append(box);
    window.__agentesKept = {
      owner,
      path: PATH,
      page: document,
      saved: picture({ owner }),
      drop: () => {
        box.remove();
        delete window.__agentesKept;
      },
    };
  };
  const shown = () => document.querySelector(".kept") !== null;

  test("once the conversation is on the page and nothing is being read", async () => {
    root.innerHTML = "";
    show();
    const qc = new QueryClient();
    qc.setQueryData(keys.me, me("ana"));
    let answer: (v: number) => void = () => {};
    void qc.fetchQuery({ queryKey: ["late"], queryFn: () => new Promise<number>((ok) => (answer = ok)) });
    replaceKeptScreen(qc, root);
    await frames(4);
    expect(shown()).toBe(true);
    root.innerHTML = PAGE;
    await frames(4);
    expect(shown()).toBe(true);
    answer(1);
    await new Promise((done) => setTimeout(done, 5));
    await frames(5);
    expect(shown()).toBe(false);
  });

  test("at once when the person does something, though answers are still on their way", async () => {
    show();
    const qc = new QueryClient();
    void qc.fetchQuery({ queryKey: ["late"], queryFn: () => new Promise<number>(() => {}) });
    replaceKeptScreen(qc, root);
    await frames(4);
    expect(shown()).toBe(true);
    window.dispatchEvent(new Event("keydown"));
    await frames(2);
    expect(shown()).toBe(false);
  });

  test("at once for another person, for nobody and at another address", async () => {
    for (const who of [me("bruno"), null]) {
      show();
      const qc = new QueryClient();
      qc.setQueryData(keys.me, who);
      replaceKeptScreen(qc, root);
      expect(shown()).toBe(false);
    }
    show();
    window.history.replaceState(null, "", "/login");
    replaceKeptScreen(new QueryClient(), root);
    expect(shown()).toBe(false);
  });

  test("left before that, the same picture is kept for the next time", async () => {
    root.innerHTML = "";
    const qc = new QueryClient();
    keepScreen(qc, root);
    await qc.fetchQuery({ queryKey: keys.me, queryFn: async () => me("ana") });
    show();
    visibility("hidden");
    expect(saved()?.html).toBe(PAGE);
  });
});
