import type { Plugin } from "vite";

/**
 * The code a workspace opens with, in a few files instead of about two hundred. Left to itself the bundler makes a file
 * for each set of pages that share a module, so the shell and a conversation came as some two hundred small ones, asked
 * for only once the app had started. Here every module they both always load belongs to one of a few layers, and
 * index.html asks for those files while the app's own still download (`preloadOpening`).
 *
 * A layer is what its roots import, less the layers before it: a file only ever imports from earlier ones, so no two
 * files wait for each other.
 */

/** What of a module's place in the graph this reads (rolldown's `ModuleInfo`). */
export interface GraphModule {
  importedIds: readonly string[];
  dynamicallyImportedIds: readonly string[];
}
export type Graph = (id: string) => GraphModule | null;

/** Where index.html's inline script takes the opening's files: empty in development, where it preloads nothing. */
export const OPENING_FILES = "/* OPENING_FILES */ {}";

const SPLIT = "?tsr-split=component";
const SHELL = `src/routes/org.$orgId.tsx${SPLIT}`;
const CHAT = ["src/pages/ChannelPage.tsx", "src/pages/DmPage.tsx"];
/** They load most of the shell already, and lead into it. */
const SETUP = [`src/routes/onboarding.tsx${SPLIT}`, `src/routes/welcome.$orgId.tsx${SPLIT}`];
/** Pages outside a workspace (sign-in, a consent, a download): what they share with it stays in files of its own. */
const OUTSIDE = /\/src\/routes\/(?!org\.)[^/]+\.tsx\?tsr-split=/;
/** The other pages of the build, each a small one of its own. */
const OTHER_PAGES = ["public-drive.html", "screen.html", "terminal.html"];

/** The layer of what the app starts with. */
const START = "start";
/** The start's own file stays `main`: an open tab compares its name with a later build's (src/lib/app-version.ts). */
const ENTRY = /\/index\.html$|\/src\/main\.tsx$|^\0/;
/** Each language stays a file of its own (vite-locale-preload.ts): a person downloads one. */
const WORDS = /\/packages\/i18n\//;

/** Everything `roots` import, themselves included, and nothing a dynamic import brings. */
export function importsOf(roots: Iterable<string>, graph: Graph): Set<string> {
  const seen = new Set<string>();
  const queue = [...roots];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (seen.has(id)) continue;
    const module = graph(id);
    if (!module) continue;
    seen.add(id);
    queue.push(...module.importedIds);
  }
  return seen;
}

/** Every module the app can load from `entry`, the lazy ones too. */
function reachable(entry: string, graph: Graph): Set<string> {
  const seen = new Set<string>();
  const queue = [entry];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (seen.has(id)) continue;
    const module = graph(id);
    if (!module) continue;
    seen.add(id);
    queue.push(...module.importedIds, ...module.dynamicallyImportedIds);
  }
  return seen;
}

/** Each module of the opening's layers, by id. The rest is the bundler's to place. `root`: the app's folder. */
export function openingLayers(folder: string, graph: Graph): Map<string, string> {
  // A module's id is written with "/" on Windows too, where the folder comes with "\\".
  const root = folder.replaceAll("\\", "/");
  const at = (path: string) => {
    const id = `${root}/${path}`;
    if (!graph(id)) throw new Error(`vite-opening-chunks: ${path} is not in the build`);
    return id;
  };
  const entry = at("index.html");
  const start = importsOf([entry], graph);
  const setup = SETUP.map(at);
  const outside = [...reachable(entry, graph)].filter((id) => OUTSIDE.test(id) && !setup.includes(id));
  const apart = importsOf([...outside, ...OTHER_PAGES.map(at)], graph);
  const shell = importsOf([at(SHELL)], graph);
  const chat = importsOf(CHAT.map(at), graph);
  const inSetup = importsOf(setup, graph);
  const own = `${root}/src/`;
  const layers: [string, (id: string) => boolean][] = [
    ["shell-kit", (id) => shell.has(id) && !id.startsWith(own)],
    ["shell-setup", (id) => shell.has(id) && inSetup.has(id)],
    ["shell", (id) => shell.has(id)],
    ["chat-kit", (id) => chat.has(id) && !id.startsWith(own)],
  ];
  // The conversation's own code is over one file's budget (scripts/bundle-budget.ts): its largest parts apart.
  for (const [name, ...paths] of [
    ["chat-documents", "src/components/live/document/DocumentEditor.tsx"],
    ["chat-cards", "src/components/ActionCard.tsx"],
    ["chat-work", "src/pages/RoutinesPage.tsx", "src/components/missions/MissionHeader.tsx"],
  ] as const) {
    const part = importsOf(paths.map(at), graph);
    layers.push([name, (id) => chat.has(id) && part.has(id)]);
  }
  layers.push(["chat", (id) => chat.has(id)]);
  const placed = new Map<string, string>();
  for (const id of start) if (!ENTRY.test(id) && !WORDS.test(id)) placed.set(id, START);
  for (const id of new Set([...shell, ...chat])) {
    if (start.has(id) || apart.has(id)) continue;
    const layer = layers.find(([, holds]) => holds(id));
    if (layer) placed.set(id, layer[0]);
  }
  return placed;
}

/** The bundler's groups for the layers (`output.codeSplitting.groups`). */
export function openingChunks(root: string) {
  let layers: Map<string, string> | null = null;
  const layerOf = (id: string, ctx: { getModuleInfo: Graph }) => {
    layers ??= openingLayers(root, (module) => ctx.getModuleInfo(module));
    return layers.get(id) ?? null;
  };
  // The layers are closed already: what a file needs is in an earlier one or in the app's start.
  const includeDependenciesRecursively = false;
  return [
    {
      // The start imports whole kits by one door (`@agenteschat/ui`) and keeps what it uses of them, which only the
      // bundler knows: it splits these by the pages that do load each, so nothing more than today comes with the start.
      // Left out of the groups, it would put some inside a lazy page's file that a layer then waits for, and back.
      name: (id: string, ctx: { getModuleInfo: Graph }) => (layerOf(id, ctx) === START ? START : null),
      entriesAware: true,
      includeDependenciesRecursively,
    },
    {
      name: (id: string, ctx: { getModuleInfo: Graph }) => {
        const layer = layerOf(id, ctx);
        return layer === START ? null : layer;
      },
      includeDependenciesRecursively,
    },
  ];
}

/** The bundler names a split group after every page that loads it: `start` and its hash say enough. */
export const chunkFileNames = (chunk: { name: string }) =>
  chunk.name.startsWith(`${START}~`) ? `assets/${START}-[hash].js` : "assets/[name]-[hash].js";

interface BuiltChunk {
  type: string;
  fileName: string;
  facadeModuleId?: string | null;
  moduleIds?: readonly string[];
  imports?: readonly string[];
  viteMetadata?: { importedCss?: Iterable<string> };
}

/** The files `modules` need, each one's imports included, scripts then stylesheets. */
export function filesOf(modules: readonly string[], bundle: Record<string, BuiltChunk>): string[] {
  const chunks = new Map(Object.values(bundle).flatMap((c) => (c.type === "chunk" ? [[c.fileName, c] as const] : [])));
  const scripts = new Set<string>();
  const styles = new Set<string>();
  // A page whose modules are all in a layer still has a small file of its own, which only names what it hands on.
  const queue = [...chunks.values()].filter((c) =>
    modules.some((m) => c.facadeModuleId === m || c.moduleIds?.includes(m)),
  );
  for (let chunk = queue.pop(); chunk; chunk = queue.pop()) {
    if (scripts.has(chunk.fileName)) continue;
    scripts.add(chunk.fileName);
    for (const css of chunk.viteMetadata?.importedCss ?? []) styles.add(css);
    for (const file of chunk.imports ?? []) {
      const next = chunks.get(file);
      if (next) queue.push(next);
    }
  }
  return [...scripts, ...styles];
}

/** Files that import each other, directly or through others: the first such ring found, or null. */
export function ringOf(bundle: Record<string, BuiltChunk>): string[] | null {
  const imports = new Map(Object.values(bundle).map((c) => [c.fileName, c.imports ?? []]));
  const done = new Set<string>();
  const path: string[] = [];
  const visit = (file: string): string[] | null => {
    const at = path.indexOf(file);
    if (at >= 0) return path.slice(at);
    if (done.has(file)) return null;
    path.push(file);
    for (const next of imports.get(file) ?? []) {
      const ring = visit(next);
      if (ring) return ring;
    }
    path.pop();
    done.add(file);
    return null;
  };
  for (const file of imports.keys()) {
    const ring = visit(file);
    if (ring) return ring;
  }
  return null;
}

/**
 * The built index.html gets the files a workspace and a conversation open with, and its inline script asks for the ones
 * its address needs: they come beside the app's own, not after the app has started and read its route.
 */
export function preloadOpening(): Plugin {
  let base = "/";
  let root = "";
  return {
    name: "agentes:preload-opening",
    apply: "build",
    configResolved(config) {
      base = config.base;
      root = config.root;
    },
    generateBundle(_options, bundle) {
      // A file that waits for one that waits for it runs before what it needs exists: the app would not open.
      const ring = ringOf(bundle as unknown as Record<string, BuiltChunk>);
      if (ring) this.error(`vite-opening-chunks: files that import each other: ${ring.join(" > ")}`);
    },
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        if (!html.includes(OPENING_FILES)) return html;
        const bundle = (ctx.bundle ?? {}) as unknown as Record<string, BuiltChunk>;
        const files = (paths: string[], less: string[] = []) =>
          filesOf(
            paths.map((p) => `${root}/${p}`),
            bundle,
          )
            .map((f) => base + f)
            .filter((f) => !html.includes(`"${f}"`) && !less.includes(f));
        const shell = files([SHELL]);
        const chat = files([`src/routes/org.$orgId.c.$channelId.tsx${SPLIT}`, ...CHAT], shell);
        return html.replace(OPENING_FILES, () => JSON.stringify({ shell, chat }));
      },
    },
  };
}
