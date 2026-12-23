import { dirname, join } from "node:path/posix";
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
  /** Its code as the bundler has it, and the names it hands out: what a kit's door is read by (`throughDoors`). */
  code?: string | null;
  exports?: readonly string[];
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

/** The start's own file stays `main`: an open tab compares its name with a later build's (src/lib/app-version.ts). */
const ENTRY = /\/index\.html$|\/src\/main\.tsx$|^\0/;
/** Each language stays a file of its own (vite-locale-preload.ts): a person downloads one. */
const WORDS = /\/packages\/i18n\/src\/(?:locales\/|en\.ts$|pt-BR\.ts$)/;
const QUERIES = /\/packages\/client\/src\/api\/queries\.ts$/;

/** A kit's one door: a module that only hands on what others make, and does nothing by itself (`sideEffects`). */
const DOOR = /\/packages\/(ui|client)\/src\/index\.ts$/;
const doorNames = (code: string, kit: string) => {
  const names = new Set<string>();
  let whole = true;
  for (const [, list = ""] of code.matchAll(
    new RegExp(`(?:import|export)\\s*\\{([^}]*)\\}\\s*from\\s*["']@agenteschat/${kit}["']`, "g"),
  )) {
    whole = false;
    for (const item of list.split(",")) {
      const name = item
        .trim()
        .split(/\s+as\s+/)[0]
        ?.trim();
      if (name) names.add(name);
    }
  }
  // `import * as ui`, a default, a form not known here: everything behind the door.
  if (
    new RegExp(
      `(?:\\*\\s*(?:as\\s+[\\w$]+\\s*)?|import\\s+[\\w$]+\\s*(?:,[^;]*)?)from\\s*["']@agenteschat/${kit}["']`,
    ).test(code)
  )
    whole = true;
  return whole ? null : names;
};

/** Whether a module hands out `name`: makes it, or passes on all that another one hands out (`export * from`). */
function hands(id: string, name: string, graph: Graph, seen = new Set<string>()): boolean {
  const module = seen.has(id) ? null : graph(id);
  if (!module) return false;
  seen.add(id);
  if (module.exports?.includes(name)) return true;
  if (!/export\s*\*\s*from/.test(module.code ?? "")) return false;
  return module.importedIds.some((next) => hands(next, name, graph, seen));
}

/** Which modules behind a door make each name, and what the door itself needs besides. */
function behind(door: string, graph: Graph) {
  const module = graph(door);
  const code = module?.code ?? "";
  const byPath = new Map((module?.importedIds ?? []).map((id) => [id.replace(/(?:\/index)?\.[cm]?[jt]sx?$/, ""), id]));
  const at = (spec: string) => byPath.get(join(dirname(door), spec).replace(/(?:\/index)?\.[cm]?[jt]sx?$/, ""));
  const makers = new Map<string, string>();
  const stars: string[] = [];
  const handed = new Set<string>();
  for (const [, list = "", spec = ""] of code.matchAll(/export\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)) {
    const id = at(spec);
    if (!id) continue;
    handed.add(id);
    for (const item of list.split(",")) {
      const name = item
        .trim()
        .split(/\s+as\s+/)
        .at(-1)
        ?.trim();
      if (name) makers.set(name, id);
    }
  }
  for (const [, spec = ""] of code.matchAll(/export\s*\*\s*from\s*["']([^"']+)["']/g)) {
    const id = at(spec);
    if (!id) continue;
    handed.add(id);
    stars.push(id);
  }
  const own = new Set(
    [...code.matchAll(/import\s+[^"';]*?\sfrom\s*["']([^"']+)["']/g)].flatMap(([, spec = ""]) => at(spec) ?? []),
  );
  return {
    /** The modules `names` come from; null when one can't be told. */
    of(names: Iterable<string>): Set<string> | null {
      const out = new Set<string>();
      for (const name of names) {
        const id = makers.get(name) ?? stars.find((star) => hands(star, name, graph));
        if (id) out.add(id);
        // Made in the door itself, from what it imports for that.
        else if (module?.exports?.includes(name)) for (const need of own) out.add(need);
        else return null;
      }
      // What the door imports and doesn't hand on: a stylesheet, code run for its effect.
      for (const id of module?.importedIds ?? []) if (!handed.has(id) && !own.has(id)) out.add(id);
      return out;
    },
  };
}

/**
 * The graph with each kit's door open only as far as each module looks through it. The start imports `@agenteschat/ui`
 * for a few of its parts and the bundler leaves out the rest; by the door alone it would seem to hold the whole kit.
 */
export function throughDoors(graph: Graph): Graph {
  const doors = new Map<string, ReturnType<typeof behind>>();
  const known = new Map<string, GraphModule | null>();
  return (id) => {
    const kept = known.get(id);
    if (kept !== undefined) return kept;
    const module = graph(id);
    if (!module?.importedIds.some((next) => DOOR.test(next))) {
      known.set(id, module);
      return module;
    }
    const importedIds = module.importedIds.flatMap((next) => {
      const kit = DOOR.exec(next)?.[1];
      if (!kit) return [next];
      let door = doors.get(next);
      if (!door) {
        door = behind(next, graph);
        doors.set(next, door);
      }
      const names = module.code ? doorNames(module.code, kit) : null;
      const makers = names && door.of(names);
      return makers ? [...makers] : [next];
    });
    const seen = { importedIds, dynamicallyImportedIds: module.dynamicallyImportedIds };
    known.set(id, seen);
    return seen;
  };
}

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
export function openingLayers(folder: string, whole: Graph): Map<string, string> {
  // A module's id is written with "/" on Windows too, where the folder comes with "\\".
  const root = folder.replaceAll("\\", "/");
  const graph = throughDoors(whole);
  const at = (path: string) => {
    const id = `${root}/${path}`;
    if (!graph(id)) throw new Error(`vite-opening-chunks: ${path} is not in the build`);
    return id;
  };
  const entry = at("index.html");
  const start = importsOf([entry], graph);
  const setup = SETUP.map(at);
  const outside = [...reachable(entry, graph)].filter((id) => OUTSIDE.test(id) && !setup.includes(id));
  const apart = importsOf(outside, graph);
  const others = OTHER_PAGES.map((page) => ({
    name: page.replace(/\W?html$/, ""),
    needs: importsOf([at(page)], graph),
  }));
  const shell = importsOf([at(SHELL)], graph);
  const chat = importsOf(CHAT.map(at), graph);
  const inSetup = importsOf(setup, graph);
  const own = `${root}/src/`;
  const client = importsOf(
    [...start].filter((id) => id.includes("/packages/client/")),
    graph,
  );
  // One file with all of the client would be over a file's budget: what it is built on, what its queries are made of,
  // and the queries.
  const under = importsOf(
    [...start].filter((id) => /\/packages\/(?!client\/|ui\/|i18n\/)/.test(id)),
    graph,
  );
  const live = importsOf(
    [...chat].filter((id) => id.includes("/packages/live/")),
    graph,
  );
  const plain = new Set([...client].filter((id) => ![...importsOf([id], graph)].some((need) => QUERIES.test(need))));
  /**
   * What the build's small pages share with the app stands apart from the start, by which of them need it: a file of
   * the start holding any of it would bring them the whole app's.
   */
  const common = (id: string) => {
    const pages = others.filter(({ needs }) => needs.has(id)).map(({ name }) => name);
    if (pages.length === 0) return null;
    // Libraries apart: with them, what the terminal and the screen share is over a file's budget.
    const kind = id.includes("/node_modules/") ? ["libs"] : [];
    return ["common", ...pages, ...(start.has(id) ? [] : ["later"]), ...kind].join("-");
  };
  const layers: [string, (id: string) => boolean][] = [
    ["start-libs", (id) => start.has(id) && id.includes("/node_modules/")],
    ["start-under", (id) => start.has(id) && under.has(id)],
    ["start-base", (id) => start.has(id) && plain.has(id)],
    ["start-client", (id) => start.has(id) && client.has(id)],
    ["start-kit", (id) => start.has(id) && !id.startsWith(own)],
    ["start", (id) => start.has(id)],
    // What a workspace shares with the pages outside one (sign-in, a consent): little, and never the rest of it.
    ["shared", (id) => apart.has(id)],
    ["shell-kit", (id) => shell.has(id) && !id.startsWith(own)],
    ["shell-setup", (id) => shell.has(id) && inSetup.has(id)],
    ["shell", (id) => shell.has(id)],
    // The engines of live files, which a conversation's cards draw from.
    ["chat-live", (id) => chat.has(id) && live.has(id)],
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
  for (const id of new Set([...start, ...shell, ...chat])) {
    if (ENTRY.test(id) || WORDS.test(id) || DOOR.test(id)) continue;
    const layer = common(id) ?? layers.find(([, holds]) => holds(id))?.[0];
    if (layer) placed.set(id, layer);
  }
  return placed;
}

/** The bundler's group for the layers (`output.codeSplitting.groups`). */
export function openingChunks(root: string) {
  let layers: Map<string, string> | null = null;
  return {
    name: (id: string, ctx: { getModuleInfo: Graph }) => {
      layers ??= openingLayers(root, (module) => ctx.getModuleInfo(module));
      return layers.get(id) ?? null;
    },
    // The layers are closed already: what a file needs is in an earlier one.
    includeDependenciesRecursively: false,
  };
}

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
