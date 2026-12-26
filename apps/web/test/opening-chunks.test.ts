import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import {
  filesOf,
  fontIn,
  type GraphModule,
  importsOf,
  OPENING_FILES,
  openingLayers,
  ringOf,
  throughDoors,
} from "../vite-opening-chunks";

const ROOT = "/srv/app/apps/web";
const SPLIT = "?tsr-split=component";
const at = (path: string) => (path.startsWith("/") ? path : `${ROOT}/${path}`);
const UI = "/srv/app/packages/ui/src";
const LIBS = "/srv/app/node_modules";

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
    [`${UI}/button.tsx`, `${UI}/tokens.ts`, `${LIBS}/react/index.js`, "/srv/app/packages/i18n/src/format.ts"],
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
  "src/components/Sidebar.tsx": [
    [`${UI}/button.tsx`, `${UI}/list.tsx`, `${UI}/sheet.tsx`, "src/components/Consent.tsx"],
  ],
  "src/components/Plan.tsx": [[]],
  "src/components/Consent.tsx": [[]],
  [`${UI}/list.tsx`]: [[]],
  [`src/routes/onboarding.tsx${SPLIT}`]: [["src/components/Plan.tsx"]],
  [`src/routes/welcome.$orgId.tsx${SPLIT}`]: [["src/components/Plan.tsx"]],
  [`src/routes/login.tsx${SPLIT}`]: [["src/components/Consent.tsx"]],
  "src/pages/ChannelPage.tsx": [
    [
      "src/components/Sidebar.tsx",
      "src/components/ActionCard.tsx",
      "src/components/MessageMore.tsx",
      `${UI}/composer.tsx`,
    ],
    ["src/components/Dialog.tsx"],
  ],
  "src/pages/DmPage.tsx": [["src/pages/ChannelPage.tsx"]],
  "src/components/agents/AgentSidebar.tsx": [[]],
  "src/components/missions/MissionHeader.tsx": [[]],
  "src/components/code/CodingThread.tsx": [[]],
  "src/components/code/CodingTaskCard.tsx": [[]],
  "src/components/MessageMore.tsx": [["src/components/BackgroundWork.tsx", "src/components/RequestCard.tsx"]],
  "src/components/BackgroundWork.tsx": [[]],
  "src/components/RequestCard.tsx": [[]],
  "src/components/ActionCard.tsx": [["src/components/live/document/DocumentEditor.tsx"]],
  "src/components/live/document/DocumentEditor.tsx": [[]],
  [`${UI}/composer.tsx`]: [[]],
  "src/components/Dialog.tsx": [[]],
  "src/pages/WikiPage.tsx": [["src/components/live/document/DocumentEditor.tsx"]],
  [`${UI}/tokens.ts`]: [[]],
  [`${UI}/sheet.tsx`]: [[`${LIBS}/react/index.js`]],
  [`${LIBS}/react/index.js`]: [[]],
  "/srv/app/packages/i18n/src/format.ts": [[]],
  "/srv/app/packages/i18n/src/en.ts": [[]],
  "public-drive.html": [[`${UI}/tokens.ts`, `${UI}/sheet.tsx`, `${LIBS}/react/index.js`]],
  "screen.html": [[`${LIBS}/react/index.js`]],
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
    expect(layer("src/components/MessageMore.tsx")).toBe("chat-messages");
    expect(layer("src/pages/ChannelPage.tsx")).toBe("chat");
  });

  test("the start keeps its own file, and what comes later or belongs to a page outside stays out", () => {
    expect(layer("src/main.tsx")).toBeNull();
    expect(layer(`${UI}/button.tsx`)).toBe("start-kit");
    expect(layer("src/components/Dialog.tsx")).toBeNull();
    expect(layer("src/pages/WikiPage.tsx")).toBeNull();
    // What a page outside shares with a workspace: the sign-in would otherwise bring the whole shell.
    expect(layer("src/components/Consent.tsx")).toBe("shared");
    // A language is a file of its own, what every language needs isn't.
    expect(layer("/srv/app/packages/i18n/src/format.ts")).toBe("start-kit");
    expect(layer("/srv/app/packages/i18n/src/en.ts")).toBeNull();
  });

  test("what the build's small pages share with the app is in no layer of the app's own", () => {
    expect(layer(`${LIBS}/react/index.js`)).toBe("common-public-drive-screen-libs");
    expect(layer(`${UI}/tokens.ts`)).toBe("common-public-drive");
    // Of the shell's, not the start's: the start never loads it.
    expect(layer(`${UI}/sheet.tsx`)).toBe("common-public-drive-later");
    // So each such page loads only files that hold nothing but what it needs.
    const graph = graphOf(APP);
    for (const page of ["public-drive.html", "screen.html", "terminal.html"]) {
      const needs = importsOf([at(page)], graph);
      const files = new Set([...needs].flatMap((id) => layers.get(id) ?? []));
      for (const [id, name] of layers)
        if (files.has(name)) expect({ page, id, needed: needs.has(id) }).toEqual({ page, id, needed: true });
    }
  });

  test("a layer only imports from the ones before it", () => {
    const order = [
      ...["common-public-drive-screen-libs", "common-public-drive", "common-public-drive-later"],
      ...["start-libs", "start-under", "start-base", "start-client", "start-kit", "start"],
      ...["shared", "shell-kit", "shell-setup", "shell"],
      ...["chat-live", "chat-kit", "chat-documents", "chat-cards", "chat-work", "chat-messages", "chat-coding", "chat"],
    ];
    const graph = graphOf(APP);
    for (const [id, name] of layers)
      for (const next of graph(id)?.importedIds ?? []) {
        const to = layers.get(next);
        if (!to) continue;
        expect(order).toContain(to);
        expect(order.indexOf(to)).toBeLessThanOrEqual(order.indexOf(name));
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
});

describe("a kit's one door opens only as far as each module looks through it", () => {
  const DOOR = `${UI}/index.ts`;
  const CLIENT = "/srv/app/packages/client/src";
  const all: Record<string, GraphModule> = {
    [DOOR]: {
      importedIds: [`${UI}/button.tsx`, `${UI}/chart/index.tsx`, `${UI}/words.ts`, `${UI}/kit.css`],
      dynamicallyImportedIds: [],
      code: `import "./kit.css";
        export { Button, type ButtonProps } from "./button";
        export { Chart as BigChart, Axis } from "./chart";
        export * from "./words";`,
      exports: ["Button", "BigChart", "Axis", "hello"],
    },
    [`${UI}/words.ts`]: {
      importedIds: [`${UI}/more-words.ts`],
      dynamicallyImportedIds: [],
      code: 'export const hello = 1; export * from "./more-words";',
      exports: ["hello"],
    },
    [`${UI}/more-words.ts`]: { importedIds: [], dynamicallyImportedIds: [], exports: ["goodbye"] },
    [`${CLIENT}/index.ts`]: {
      importedIds: [`${CLIENT}/api/queries.ts`, `${CLIENT}/api/http.ts`],
      dynamicallyImportedIds: [],
      code: `import { createHttpApi } from "./api/http";
        export * from "./api/queries";
        export function createApiClient() { return createHttpApi(); }`,
      exports: ["useMe", "createApiClient"],
    },
    [`${CLIENT}/api/queries.ts`]: { importedIds: [], dynamicallyImportedIds: [], exports: ["useMe"] },
  };
  /** What a module with this code is taken to import. */
  const seen = (code: string | null, door = DOOR) => {
    const graph = throughDoors((id) =>
      id === "/me.tsx" ? { importedIds: ["/other.ts", door], dynamicallyImportedIds: [], code } : (all[id] ?? null),
    );
    return [...(graph("/me.tsx")?.importedIds ?? [])].sort();
  };

  test("the parts it names, under the names the door gives them, and the door's own styles", () => {
    expect(seen('import { Button } from "@agenteschat/ui";')).toEqual([
      "/other.ts",
      `${UI}/button.tsx`,
      `${UI}/kit.css`,
    ]);
    expect(seen('import {\n  BigChart as C,\n  hello,\n} from "@agenteschat/ui";')).toEqual([
      "/other.ts",
      `${UI}/chart/index.tsx`,
      `${UI}/kit.css`,
      `${UI}/words.ts`,
    ]);
  });

  test("a name passed on twice, one `export *` behind another, still opens the door no further", () => {
    expect(seen('import { goodbye } from "@agenteschat/ui";')).toEqual([
      "/other.ts",
      `${UI}/kit.css`,
      `${UI}/words.ts`,
    ]);
  });

  test("what the door makes itself: what it needs for that", () => {
    const door = `${CLIENT}/index.ts`;
    expect(seen('import { useMe } from "@agenteschat/client";', door)).toEqual([
      "/other.ts",
      `${CLIENT}/api/queries.ts`,
    ]);
    expect(seen('import { createApiClient } from "@agenteschat/client";', door)).toEqual([
      "/other.ts",
      `${CLIENT}/api/http.ts`,
    ]);
  });

  test("the whole door when it can't be told: never less than the module needs", () => {
    for (const code of [
      'import * as ui from "@agenteschat/ui";',
      'export * from "@agenteschat/ui";',
      'import ui, { Button } from "@agenteschat/ui";',
      'import { Button } from "@agenteschat/ui"; import * as ui from "@agenteschat/ui";',
      'import { Unknown } from "@agenteschat/ui";',
      "const x = 1;",
      null,
    ])
      expect({ code, seen: seen(code) }).toEqual({ code, seen: ["/other.ts", DOOR] });
  });
});

describe("a live file's card takes its small drawing, not the editor behind the same door", () => {
  const WEB = "/srv/app/apps/web/src/components";
  const LIVE = "/srv/app/packages/live/src";
  const plain = (code: string, importedIds: string[] = [], exports: string[] = []): GraphModule => ({
    importedIds,
    dynamicallyImportedIds: [],
    code,
    exports,
  });
  const CANVAS = `${WEB}/live/canvas/index.ts`;
  const all: Record<string, GraphModule> = {
    [CANVAS]: plain('export { Canvas } from "./Canvas";\nexport { CanvasMini } from "./CanvasMini";', [
      `${WEB}/live/canvas/Canvas.tsx`,
      `${WEB}/live/canvas/CanvasMini.tsx`,
    ]),
    [`${LIVE}/index.ts`]: plain('export * from "./colors";\nexport * from "./slides";', [
      `${LIVE}/colors.ts`,
      `${LIVE}/slides/index.ts`,
    ]),
    [`${LIVE}/colors.ts`]: plain("", [], ["COLORS"]),
    [`${LIVE}/slides/index.ts`]: plain(
      'export { move as moveSlide } from "./ops";\nexport { THEMES } from "./themes";',
      [`${LIVE}/slides/ops.ts`, `${LIVE}/slides/themes.ts`],
      ["moveSlide", "THEMES"],
    ),
  };
  const seen = (id: string, code: string, door: string) =>
    throughDoors((asked) => (asked === id ? plain(code, [door]) : (all[asked] ?? null)))(id)?.importedIds;

  test("from beside it, from elsewhere in the app, and never another folder's door", () => {
    const mini = [`${WEB}/live/canvas/CanvasMini.tsx`];
    expect(seen(`${WEB}/live/LiveCover.tsx`, 'import { CanvasMini } from "./canvas";', CANVAS)).toEqual(mini);
    expect(seen(`${WEB}/drive/Row.tsx`, 'import { CanvasMini } from "@/components/live/canvas";', CANVAS)).toEqual(
      mini,
    );
    // Its own "./canvas" is not this door: what it takes from this one can't be told.
    expect(seen(`${WEB}/drive/Row.tsx`, 'import { CanvasMini } from "./canvas";', CANVAS)).toEqual([CANVAS]);
  });

  test("through one door into another, by the name each gives", () => {
    const me = `${WEB}/live/LiveCover.tsx`;
    expect(seen(me, 'import { THEMES } from "@agenteschat/live/slides";', `${LIVE}/slides/index.ts`)).toEqual([
      `${LIVE}/slides/themes.ts`,
    ]);
    expect(seen(me, 'import { COLORS, moveSlide } from "@agenteschat/live";', `${LIVE}/index.ts`)).toEqual([
      `${LIVE}/colors.ts`,
      `${LIVE}/slides/ops.ts`,
    ]);
    expect(seen(me, 'import * as live from "@agenteschat/live";', `${LIVE}/index.ts`)).toEqual([`${LIVE}/index.ts`]);
  });
});

/** The files index.html asks for before the app runs, at this address. */
function asked(pathname: string, lastOrg: string | null = null) {
  const html = readFileSync(join(ROOT_WEB, "index.html"), "utf8").replace(
    OPENING_FILES,
    JSON.stringify({
      shell: ["/assets/shell.js", "/assets/shell.css", "/assets/words.woff2"],
      chat: ["/assets/chat.js", "/assets/code.woff2"],
    }),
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
    ...(l.hasAttribute("as") ? [l.getAttribute("as")] : []),
  ]);
}
const ROOT_WEB = join(import.meta.dir, "..");

describe("index.html asks for what its address opens with", () => {
  test("a font by its own name, never one of its other alphabets; one that is gone stops the build", () => {
    const files = [
      "assets/source-sans-3-latin-ext-wght-normal-C8iNium2.woff2",
      "assets/source-sans-3-latin-wght-normal-Bo_j9asI.woff2",
    ];
    expect(fontIn("source-sans-3-latin-wght-normal", files)).toBe(files[1] as string);
    expect(() => fontIn("jetbrains-mono-latin-wght-normal", files)).toThrow("jetbrains-mono-latin-wght-normal");
  });

  test("the boot sky's mark comes before all of it", () => {
    const html = readFileSync(join(ROOT_WEB, "index.html"), "utf8");
    const mark = /<div class="boot"[^>]*><img src="([^"]+)"/.exec(html)?.[1];
    const first = html.indexOf(`<link rel="preload" href="${mark}" as="image"`);
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(html.indexOf("<script>"));
  });

  const shell = [
    ["modulepreload", "/assets/shell.js"],
    ["preload", "/assets/shell.css", "style"],
    ["preload", "/assets/words.woff2", "font"],
  ];
  const chat = [
    ["modulepreload", "/assets/chat.js"],
    ["preload", "/assets/code.woff2", "font"],
  ];
  test("a workspace's page: the shell; a conversation's: its files too", () => {
    expect(asked("/org/o1/home")).toEqual(shell);
    expect(asked("/org/o1/c/c1")).toEqual([...shell, ...chat]);
    expect(asked("/org/o1/dm/agent/a1")).toEqual([...shell, ...chat]);
  });
  test("the app's own address: the shell where this browser had a workspace open, nothing for a newcomer", () => {
    expect(asked("/", "o1")).toEqual(shell);
    expect(asked("/")).toEqual([]);
    expect(asked("/login")).toEqual([]);
  });
});
