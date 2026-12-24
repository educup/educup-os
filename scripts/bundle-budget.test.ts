import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { rings, weigh } from "./bundle-budget";

test("the first load counts the entry, what index.html preloads and its stylesheets; the rest by its biggest file", () => {
  const dist = mkdtempSync(join(tmpdir(), "budget-"));
  mkdirSync(join(dist, "assets"));
  // Random bytes don't shrink: their gzip size is about their own.
  const file = (name: string, kib: number) =>
    writeFileSync(join(dist, "assets", name), crypto.getRandomValues(new Uint8Array(kib * 1024)));
  file("main-a.js", 30);
  file("queries-b.js", 20);
  file("SettingsPage-c.js", 50);
  file("mermaid.min-d.js", 90);
  file("es-e.js", 40);
  writeFileSync(join(dist, "assets", "main-f.css"), crypto.getRandomValues(new Uint8Array(10 * 1024)));
  writeFileSync(
    join(dist, "index.html"),
    `<script type="module" crossorigin src="/assets/main-a.js"></script>
     <link rel="modulepreload" crossorigin href="/assets/queries-b.js">
     <link rel="stylesheet" crossorigin href="/assets/main-f.css">`,
  );
  writeFileSync(
    join(dist, "screen.html"),
    `<script type="module" crossorigin src="/assets/SettingsPage-c.js"></script>
     <link rel="modulepreload" crossorigin href="/assets/queries-b.js">`,
  );
  const w = weigh(dist);
  expect(w.pages).toEqual([["screen.html", 70]]);
  expect(w.page).toBe(0.1);
  expect(w.startJs).toBe(50);
  expect(w.startCss).toBe(10);
  expect(w.chunk[0]).toBe("SettingsPage-c.js");
  expect(w.locale[0]).toBe("es-e.js");
});

test("measure the actual web gzip asset and reject stale compressed copies", () => {
  const dist = mkdtempSync(join(tmpdir(), "budget-precompressed-"));
  try {
    mkdirSync(join(dist, "assets"));
    writeFileSync(join(dist, "index.html"), "");
    const locale = join(dist, "assets", "es-test.js");
    const text = "recordatorio ".repeat(2048);
    const compressed = gzipSync(text, { level: 9 });
    writeFileSync(locale, text);
    writeFileSync(`${locale}.gz`, compressed);
    expect(weigh(dist).locale[1]).toBe(compressed.byteLength);
    writeFileSync(locale, `${text}!`);
    expect(() => weigh(dist)).toThrow("Stale gzip");
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
});

test("scripts that import each other in a ring are named; one loaded later isn't part of it", () => {
  const dist = mkdtempSync(join(tmpdir(), "rings-"));
  mkdirSync(join(dist, "assets"));
  const file = (name: string, text: string) => writeFileSync(join(dist, "assets", name), text);
  file("main.js", `import { a } from "./a.js"; import("./page.js").then(() => a);`);
  file("page.js", `import { a } from "./a.js"; import "./main.js"; console.log(a);`);
  file("a.js", "export const a = 1;");
  expect(rings(dist)).toEqual([]);
  file("a.js", `import { b } from "./b.js"; export const a = () => b;`);
  file("b.js", `import { a } from "./a.js"; export const b = [a];`);
  expect(rings(dist).sort()).toEqual(["a.js", "b.js"]);
});
