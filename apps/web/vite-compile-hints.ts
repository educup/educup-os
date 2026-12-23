import type { Plugin } from "vite";

/**
 * Files whose functions Chrome compiles all at once, off the page's thread, and keeps compiled. Left to itself it keeps
 * only what ran while a file loaded: it writes its cache on the second visit before the app draws, and never again, so
 * the 3,600 functions that draw a conversation were compiled at every visit. Only the files an opening runs a good part
 * of: a function kept for nothing costs disk, memory and a longer second visit, the one that writes the cache.
 * Other browsers read the line as a comment.
 */
export const HINT = "//# allFunctionsCalledOnLoad\n";
export const HINTED = /^(?:main|start(?:-\w+)*|common(?:-\w+)*|shared|shell|chat)$/;

interface BuiltFile {
  type: string;
  fileName: string;
  name?: string | undefined;
  code?: string;
  map?: { mappings: string } | null;
  source?: string | Uint8Array;
}

/** Puts the line on top of each such file, and a line in its source map with it. */
export function hintFiles(bundle: Record<string, BuiltFile>) {
  for (const file of Object.values(bundle)) {
    if (file.type !== "chunk" || file.code === undefined || !HINTED.test(file.name ?? "")) continue;
    file.code = HINT + file.code;
    if (file.map) file.map.mappings = `;${file.map.mappings}`;
    const map = bundle[`${file.fileName}.map`];
    if (map?.type === "asset" && map.source !== undefined) {
      const text = typeof map.source === "string" ? map.source : new TextDecoder().decode(map.source);
      const json = JSON.parse(text) as { mappings: string };
      map.source = JSON.stringify({ ...json, mappings: `;${json.mappings}` });
    }
  }
}

export function compileHints(): Plugin {
  return {
    name: "agentes:compile-hints",
    apply: "build",
    enforce: "post",
    // After all else: the line only counts before any code, and the bundler puts a file's list of others on top.
    generateBundle: { order: "post", handler: (_options, bundle) => hintFiles(bundle as Record<string, BuiltFile>) },
  };
}
