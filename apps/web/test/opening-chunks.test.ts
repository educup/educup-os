import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import {
  chunkFileNames,
  filesOf,
  type GraphModule,
  OPENING_FILES,
  openingLayers,
  ringOf,
} from "../vite-opening-chunks";

const ROOT = "/srv/app/apps/web";
const SPLIT = "?tsr-split=component";
const at = (path: string) => (path.startsWith("/") ? path : `${ROOT}/${path}`);
const UI = "/srv/app/packages/ui/src";

/** A small app: each module, what it imports and what it loads later. */
function graphOf(modules: Record<string, [string[], string[]?]>) {
  const all = new Map<string, GraphModule>(
    Object.entries(modules).map(([id, [statics, lazy = []]]) => [
      at(id),
      { importedIds: statics.map(at), dynamicallyImportedIds: lazy.map(at) },
    ]),
  );
  return (id: string) => all.get(id) ?? null;
}

const APP: Record<string, [string[], string[]?]> = {
  "index.html": [["src/main.tsx"]],
  "src/main.tsx": [
    [`${UI}/button.tsx`],
    [
      `src/routes/org.$orgId.tsx${SPLIT}`,
      `src/routes/onboarding.tsx${SPLIT}`,
      `src/routes/welcome.$orgId.tsx${SPLIT}`,
      `src/routes/login.tsx${SPLIT}`,
      "src/pages/ChannelPage.tsx",
      "src/pages/DmPage.tsx",
      "src/pages/WikiPage.tsx",
    ],
  ],
  [`${UI}/button.tsx`]: [[]],
  [`src/routes/org.$orgId.tsx${SPLIT}`]: [["src/components/Sidebar.tsx", "src/components/Plan.tsx"]],
  "src/components/Sidebar.tsx": [[`${UI}/button.tsx`, `${UI}/list.tsx`, "src/components/Consent.tsx"]],
  "src/components/Plan.tsx": [[]],
  "src/components/Consent.tsx": [[]],
  [`${UI}/list.tsx`]: [[]],
  [`src/routes/onboarding.tsx${SPLIT}`]: [["src/components/Plan.tsx"]],
  [`src/routes/welcome.$orgId.tsx${SPLIT}`]: [["src/components/Plan.tsx"]],
  [`src/routes/login.tsx${SPLIT}`]: [["src/components/Consent.tsx"]],
  "src/pages/ChannelPage.tsx": [
    ["src/components/Sidebar.tsx", "src/components/ActionCard.tsx", `${UI}/composer.tsx`],
    ["src/components/Dialog.tsx"],
  ],
  "src/pages/DmPage.tsx": [["src/pages/ChannelPage.tsx"]],
  "src/pages/RoutinesPage.tsx": [[]],
  "src/components/missions/MissionHeader.tsx": [[]],
  "src/components/ActionCard.tsx": [["src/components/live/document/DocumentEditor.tsx"]],
  "src/components/live/document/DocumentEditor.tsx": [[]],
  [`${UI}/composer.tsx`]: [[]],
  "src/components/Dialog.tsx": [[]],
  "src/pages/WikiPage.tsx": [["src/components/live/document/DocumentEditor.tsx"]],
  "public-drive.html": [[]],
  "screen.html": [[]],
  "terminal.html": [[]],
};

describe("the opening's files (vite-opening-chunks.ts)", () => {
  const layers = openingLayers(ROOT, graphOf(APP));
  const layer = (path: string) => layers.get(at(path)) ?? null;

  test("what the shell and a conversation always load goes in a few layers", () => {
    expect(layer(`${UI}/list.tsx`)).toBe("shell-kit");
    expect(layer("src/components/Plan.tsx")).toBe("shell-setup");
    expect(layer("src/components/Sidebar.tsx")).toBe("shell");
    expect(layer(`${UI}/composer.tsx`)).toBe("chat-kit");
    expect(layer("src/components/live/document/DocumentEditor.tsx")).toBe("chat-documents");
    expect(layer("src/components/ActionCard.tsx")).toBe("chat-cards");
    expect(layer("src/pages/ChannelPage.tsx")).toBe("chat");
  });

  test("the start keeps its own file, and what comes later or belongs to a page outside stays out", () => {
    expect(layer("src/main.tsx")).toBeNull();
    expect(layer(`${UI}/button.tsx`)).toBe("start");
    expect(layer("src/components/Dialog.tsx")).toBeNull();
    expect(layer("src/pages/WikiPage.tsx")).toBeNull();
    // The sign-in would otherwise bring the whole shell.
    expect(layer("src/components/Consent.tsx")).toBeNull();
  });

  test("a layer only imports from the ones before it", () => {
    const order = [
      "start",
      "shell-kit",
      "shell-setup",
      "shell",
      "chat-kit",
      "chat-documents",
      "chat-cards",
      "chat-work",
      "chat",
    ];
    const graph = graphOf(APP);
    for (const [id, name] of layers)
      for (const next of graph(id)?.importedIds ?? []) {
        const to = layers.get(next);
        if (to) expect(order.indexOf(to)).toBeLessThanOrEqual(order.indexOf(name));
      }
  });

  test("a page that moved stops the build instead of leaving its files behind", () => {
    const { "src/pages/DmPage.tsx": _gone, ...rest } = APP;
    expect(() => openingLayers(ROOT, graphOf(rest))).toThrow("src/pages/DmPage.tsx");
  });

  test("files that import each other are found, through others too", () => {
    const chunk = (fileName: string, imports: string[]) => ({ type: "chunk", fileName, imports });
    expect(ringOf({ a: chunk("a.js", ["b.js", "c.js"]), b: chunk("b.js", ["c.js"]), c: chunk("c.js", []) })).toBeNull();
    expect(ringOf({ a: chunk("a.js", ["b.js"]), b: chunk("b.js", ["c.js"]), c: chunk("c.js", ["b.js"]) })).toEqual([
      "b.js",
      "c.js",
    ]);
  });

  test("the files of a page: its own, what they import and their stylesheets", () => {
    const bundle = {
      page: {
        type: "chunk",
        fileName: "assets/page.js",
        moduleIds: ["/page"],
        imports: ["assets/kit.js"],
        viteMetadata: { importedCss: new Set(["assets/page.css"]) },
      },
      kit: { type: "chunk", fileName: "assets/kit.js", moduleIds: ["/kit"], imports: [] },
      other: { type: "chunk", fileName: "assets/other.js", moduleIds: ["/other"], imports: ["assets/kit.js"] },
    };
    expect(filesOf(["/page"], bundle)).toEqual(["assets/page.js", "assets/kit.js", "assets/page.css"]);
  });

  test("a page whose code is all in a layer: the small file that hands it on, too", () => {
    const bundle = {
      layer: { type: "chunk", fileName: "assets/chat.js", moduleIds: ["/page"], imports: [] },
      page: {
        type: "chunk",
        fileName: "assets/ChannelPage.js",
        facadeModuleId: "/page",
        moduleIds: [],
        imports: ["assets/chat.js"],
      },
    };
    expect(filesOf(["/page"], bundle).sort()).toEqual(["assets/ChannelPage.js", "assets/chat.js"]);
  });

  test("a split group's name is short, any other keeps its own", () => {
    expect(chunkFileNames({ name: "start~main~AgentPage" })).toBe("assets/start-[hash].js");
    expect(chunkFileNames({ name: "ChannelPage" })).toBe("assets/[name]-[hash].js");
  });
});

/** The files index.html asks for before the app runs, at this address. */
function asked(pathname: string, lastOrg: string | null = null) {
  const html = readFileSync(join(ROOT_WEB, "index.html"), "utf8").replace(
    OPENING_FILES,
    JSON.stringify({ shell: ["/assets/shell.js", "/assets/shell.css"], chat: ["/assets/chat.js"] }),
  );
  const doc = new DOMParser().parseFromString(html, "text/html");
  const globals = {
    window: {},
    document: doc,
    location: { href: `https://app.example.com${pathname}`, pathname, reload: () => {} },
    navigator: { languages: ["en"], language: "en" },
    localStorage: { getItem: (key: string) => (key === "agentes.lastOrg" ? lastOrg : null) },
    sessionStorage: { getItem: () => null, setItem: () => {} },
    matchMedia: () => ({ matches: false }),
    addEventListener: () => {},
    fetch: () => Promise.resolve(new Response()),
  };
  for (const script of doc.querySelectorAll("script:not([src])"))
    new Function(...Object.keys(globals), script.textContent ?? "")(...Object.values(globals));
  return [...doc.querySelectorAll('link[href^="/assets/"]')].map((l) => [
    l.getAttribute("rel"),
    l.getAttribute("href"),
  ]);
}
const ROOT_WEB = join(import.meta.dir, "..");

describe("index.html asks for what its address opens with", () => {
  test("the boot sky's mark comes before all of it", () => {
    const html = readFileSync(join(ROOT_WEB, "index.html"), "utf8");
    const mark = /<div class="boot"[^>]*><img src="([^"]+)"/.exec(html)?.[1];
    const first = html.indexOf(`<link rel="preload" href="${mark}" as="image"`);
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(html.indexOf("<script>"));
  });

  const shell = [
    ["modulepreload", "/assets/shell.js"],
    ["preload", "/assets/shell.css"],
  ];
  test("a workspace's page: the shell; a conversation's: its files too", () => {
    expect(asked("/org/o1/home")).toEqual(shell);
    expect(asked("/org/o1/c/c1")).toEqual([...shell, ["modulepreload", "/assets/chat.js"]]);
    expect(asked("/org/o1/dm/agent/a1")).toEqual([...shell, ["modulepreload", "/assets/chat.js"]]);
  });
  test("the app's own address: the shell where this browser had a workspace open, nothing for a newcomer", () => {
    expect(asked("/", "o1")).toEqual(shell);
    expect(asked("/")).toEqual([]);
    expect(asked("/login")).toEqual([]);
  });
});
