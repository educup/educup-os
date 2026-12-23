import { expect, test } from "bun:test";
import { join } from "node:path";
// @ts-expect-error: @babel/core ships no types (the build's React compiler brings it), and the parse is walked untyped
import { transformAsync } from "@babel/core";
import compiler from "babel-plugin-react-compiler";
import { Glob } from "bun";

/**
 * "2 min ago" moves on by itself. The build keeps the answer of a call for as long as what it is given is the same
 * (React Compiler), so a component that says it without the time says for good what it first did. The other tests run
 * the app without the compiler and can't see it.
 */
const SRC = join(import.meta.dir, "../src");

test("no component says how long ago something was without the time: `useAgo`, `useWhenAt` and `useTimeWords` do", async () => {
  const said: string[] = [];
  for await (const file of new Glob("**/*.tsx").scan(SRC)) {
    const text = await Bun.file(join(SRC, file)).text();
    // The words' own three arguments and nothing after them, a moment's own brackets included.
    for (const [call] of text.matchAll(
      /\b(?:relativeTime|whenAt|whenText|whenWords)\(\s*t,\s*[\w.]+,\s*(?:[^(),]|\([^()]*\))+,?\s*\)/g,
    ))
      if (!/\bnow\b/.test(call)) said.push(`${file}: ${call}`);
  }
  expect(said).toEqual([]);
});

test("the build still has those words depend on the time", async () => {
  const filename = join(SRC, "hooks/useAgo.ts");
  const built = await transformAsync(await Bun.file(filename).text(), {
    filename,
    configFile: false,
    babelrc: false,
    parserOpts: { plugins: ["typescript"] },
    plugins: [[compiler, { panicThreshold: "none" }]],
  });
  // What it keeps is made again as `now` moves: it leaves out, in silence, what isn't used inside.
  expect(built?.code).toMatch(/!== now\b/);
});
