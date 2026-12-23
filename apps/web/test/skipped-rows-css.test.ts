import { expect, test } from "bun:test";
import { join } from "node:path";
import { Glob } from "bun";

/**
 * Chrome's accessibility tree has nothing inside a row that `content-visibility: auto` never drew: a screen reader finds
 * no words and no buttons there. So a rule that skips rows does it only until they are drawn (`data-drawn`,
 * `useDrawnInTurn`).
 */
const KNOWN = [
  /**
   * Still skips its messages for good, from before that was known. In a channel of 100 messages, 12 to 17 of the 99 rows
   * have their words in the tree (Chrome 159, December 2026). Taking the rule out gives all 99 and, in a workspace of 400
   * channels on a computer four times slower, costs: switching to the busiest channel 819 to 1,349 ms, typing 40 letters
   * 1,969 to 2,705 ms, opening the app again 8,980 to 10,184 ms (each slower in 3 of 3 pairs). Scrolling up 12 screens
   * takes less, 3,038 to 2,496 ms; a channel's first opening and messages arriving show no clear difference. Drawing the
   * rows in turns (`useDrawnInTurn`) wasn't tried here.
   */
  ".channel__messages .ac-msg",
];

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
