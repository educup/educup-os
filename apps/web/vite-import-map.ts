import { createHash } from "node:crypto";
import type { Plugin } from "vite";

/**
 * The files of a build name each other by names that never change, and each page says which file each name is now
 * (`build.chunkImportMap`). With the files' own names inside each other, one word changed renamed every file that led
 * to it: a deploy had everyone download two thirds of the app again.
 */

/** What is read of a built file. */
export interface MappedChunk {
  type: string;
  fileName: string;
  imports?: readonly string[];
  dynamicImports?: readonly string[];
  viteMetadata?: { importedCss?: Iterable<string> };
}

const MAP = /[ \t]*<script type="importmap">([\s\S]*?)<\/script>\n?/;

/** Everything a page can come to load, by file name: what its HTML names and all that those lead to. */
function reached(html: string, bundle: Record<string, MappedChunk>, now: ReadonlyMap<string, string>): Set<string> {
  const chunks = new Map(Object.values(bundle).map((chunk) => [chunk.fileName, chunk]));
  const seen = new Set<string>();
  const queue = [...chunks.keys()].filter((file) => html.includes(`"/${file}"`));
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const chunk = chunks.get(file);
    if (chunk?.type !== "chunk") continue;
    const next = [
      ...(chunk.imports ?? []),
      ...(chunk.dynamicImports ?? []),
      ...(chunk.viteMetadata?.importedCss ?? []),
    ];
    for (const name of next) queue.push(now.get(name) ?? name);
  }
  return seen;
}

/**
 * A page with its map before anything that asks for a script: a browser that already asked for one ignores a map that
 * comes after. The bundler leaves it below the inline script, which asks for the opening's files. Only the names this
 * page can meet, in order (it packs smaller). `agentes-files` is a mark of all its files together, for an open tab to
 * tell a new version by (src/lib/app-version.ts): the start's own name no longer changes with what it leads to.
 */
export function mapFirst(html: string, bundle: Record<string, MappedChunk>): string {
  const found = MAP.exec(html);
  if (!found) return html;
  const { imports } = JSON.parse(found[1] ?? "{}") as { imports: Record<string, string> };
  // Build-time notes in the head take room in the first response. Only strip whole comment lines before the boot script.
  const rest = html.replace(MAP, "").replace(/^[\t ]*<!--[^>]*-->\s*$/gm, "");
  const bare = (path: string) => path.replace(/^\//, "");
  const files = reached(rest, bundle, new Map(Object.entries(imports).map(([k, v]) => [bare(k), bare(v)])));
  const kept = Object.entries(imports)
    .filter(([, file]) => files.has(bare(file)))
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const mark = createHash("sha256")
    .update([...files].sort().join("\n"))
    .digest("base64url")
    .slice(0, 12);
  const tags = `<meta name="agentes-files" content="${mark}" />\n    <script type="importmap">${JSON.stringify({ imports: Object.fromEntries(kept) })}</script>`;
  const out = rest.replace(/<meta charset="[^"]*" ?\/?>/i, (charset) => `${charset}\n    ${tags}`);
  if (out === rest) throw new Error("vite-import-map: a page with scripts has no <meta charset>");
  return out;
}

export function importMapFirst(): Plugin {
  return {
    name: "agentes:import-map-first",
    apply: "build",
    enforce: "post",
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        const files = bundle as unknown as Record<string, MappedChunk>;
        for (const out of Object.values(bundle))
          if (out.type === "asset" && out.fileName.endsWith(".html")) out.source = mapFirst(String(out.source), files);
        delete bundle["importmap.json"];
      },
    },
  };
}
