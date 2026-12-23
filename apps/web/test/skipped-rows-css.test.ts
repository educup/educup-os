import { expect, test } from "bun:test";
import { join } from "node:path";
import { Glob } from "bun";

/**
 * Chrome's accessibility tree has nothing inside a row that `content-visibility: auto` never drew: a screen reader finds
 * no words and no buttons there. So a rule that skips rows does it only until they are drawn (`data-drawn`,
 * `useDrawnInTurn`). These skipped theirs before that was known, and still do.
 */
const KNOWN = [".channel__messages .ac-msg", ".ib-list .ib-row", ".threads-groups .thread-row"];

const skips = (css: string) =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{[^{}]*content-visibility:\s*auto\b[^{}]*\}/g)].map((m) =>
    (m[1] ?? "").trim().replace(/\s+/g, " "),
  );
const forGood = (selector: string) => !/:not\([^)]*\[data-drawn\][^)]*\)/.test(selector);

test("no rule leaves rows out of a screen reader's reach for good", async () => {
  expect(
    skips("@media screen { .a:not([data-drawn]) { content-visibility: auto } .b { content-visibility: auto; } }"),
  ).toEqual([".a:not([data-drawn])", ".b"]);
  const found: string[] = [];
  const root = join(import.meta.dir, "../../..");
  for (const dir of ["apps/web/src", "packages/ui/src"])
    for await (const file of new Glob("**/*.css").scan(join(root, dir)))
      found.push(...skips(await Bun.file(join(root, dir, file)).text()));
  expect(found).toContain(".artifact-lines:not([data-laying], [data-drawn])");
  expect(found.filter(forGood).sort()).toEqual([...KNOWN].sort());
});
