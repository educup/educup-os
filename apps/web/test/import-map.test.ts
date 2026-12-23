import { describe, expect, test } from "bun:test";
import { type MappedChunk, mapFirst } from "../vite-import-map";

const chunk = (fileName: string, more: Partial<MappedChunk> = {}): MappedChunk => ({
  type: "chunk",
  fileName,
  ...more,
});
const bundleOf = (...chunks: MappedChunk[]) => Object.fromEntries(chunks.map((c) => [c.fileName, c]));

const MAP = {
  "/assets/shared-name.js": "/assets/shared-now.js",
  "/assets/page-name.js": "/assets/page-now.js",
  "/assets/page-name.css": "/assets/page-now.css",
  "/assets/main-name.js": "/assets/main-now.js",
  "/assets/other-name.js": "/assets/other-now.js",
};
const files = bundleOf(
  chunk("assets/main-now.js", { imports: ["assets/shared-name.js"], dynamicImports: ["assets/page-name.js"] }),
  chunk("assets/shared-now.js"),
  // Named by the file itself, as the bundler does before it writes the names in.
  chunk("assets/page-now.js", {
    imports: ["assets/shared-now.js", "assets/main-now.js"],
    viteMetadata: { importedCss: ["assets/page-now.css"] },
  }),
  { type: "asset", fileName: "assets/page-now.css" },
  chunk("assets/other-now.js"),
);
const page = (extra = "") => `<!doctype html>
<html><head>
    <meta charset="UTF-8" />
    <title>x</title>
    <script>ask("/api");</script>
    <script type="importmap">${JSON.stringify({ imports: MAP })}</script>
    <script type="module" crossorigin src="/assets/main-now.js"></script>${extra}
  </head></html>`;
const mapOf = (html: string) =>
  JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(html)?.[1] ?? "{}").imports as Record<string, string>;
const markOf = (html: string) => /name="agentes-files" content="([^"]+)"/.exec(html)?.[1];

describe("a page's map of its files (vite-import-map.ts)", () => {
  test("comes before every script: one that asked for a module first would leave it ignored", () => {
    const html = mapFirst(page(), files);
    expect(html.match(/importmap/g)).toHaveLength(1);
    expect(html.indexOf("importmap")).toBeLessThan(html.indexOf("<script>"));
    expect(html.indexOf("importmap")).toBeGreaterThan(html.indexOf("<meta charset"));
  });

  test("holds the names this page can come to meet, lazy ones and stylesheets too, and no other page's", () => {
    expect(Object.keys(mapOf(mapFirst(page(), files)))).toEqual([
      "/assets/main-name.js",
      "/assets/page-name.css",
      "/assets/page-name.js",
      "/assets/shared-name.js",
    ]);
    const other = page().replace('src="/assets/main-now.js"', 'src="/assets/other-now.js"');
    expect(mapOf(mapFirst(other, files))).toEqual({ "/assets/other-name.js": "/assets/other-now.js" });
  });

  test("its mark changes with any file it leads to, and with no other", () => {
    const renamed = (from: string, to: string) => {
      const swap = (s: string) => s.replaceAll(from, to);
      return markOf(mapFirst(swap(page()), JSON.parse(swap(JSON.stringify(files)))));
    };
    const mark = markOf(mapFirst(page(), files));
    expect(mark).toBeTruthy();
    expect(renamed("nothing", "x")).toBe(mark);
    expect(renamed("other-now", "other-later")).toBe(mark);
    expect(renamed("page-now.js", "page-later.js")).not.toBe(mark);
    expect(renamed("page-now.css", "page-later.css")).not.toBe(mark);
  });

  test("a page with no scripts stays as it is; one with nowhere to put its map stops the build", () => {
    expect(mapFirst("<html><head></head></html>", files)).toBe("<html><head></head></html>");
    expect(() => mapFirst(page().replace('<meta charset="UTF-8" />', ""), files)).toThrow("charset");
  });
});
