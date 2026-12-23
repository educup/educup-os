import type { Plugin } from "vite";

/** The module through which the bundler loads a part of the app, its other files and its stylesheets with it. */
const HELPER = "\0vite/preload-helper.js";
const EXPORT = "export const __vitePreload = ";

/**
 * That module, which now also says which stylesheets each part came with, once they are asked for
 * (src/lib/quiet-styles.ts). In the build's small pages nobody listens.
 */
export function tellStyles(code: string): string {
  if (code.split(EXPORT).length !== 2 || !code.includes("assetsURL") || !code.includes("isCssPreloadUrl"))
    throw new Error("vite-quiet-styles: the bundler's preload helper is not as it was");
  return `${code.replace(EXPORT, "const loadPart = ")};
export const __vitePreload = (part, deps, importer) => {
  const asked = loadPart(part, deps, importer);
  const told = globalThis.__agentesStyles;
  if (told && deps && deps.length > 0) {
    const files = deps.map((dep) => new URL(import.meta.resolve(assetsURL(dep, importer))));
    told(files.filter(isCssPreloadUrl).map((file) => file.href));
  }
  return asked;
};`;
}

export function quietStyles(): Plugin {
  return {
    name: "agentes:quiet-styles",
    apply: "build",
    enforce: "post",
    transform: {
      filter: { id: /preload-helper\.js$/ },
      handler: (code, id) => (id === HELPER ? tellStyles(code) : null),
    },
  };
}
