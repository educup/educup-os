import { expect, test } from "bun:test";
import { createRequire } from "node:module";

/** The kit's parts drawn by the hundred, or again on every key: each must keep what it drew last (React Compiler). */
const BUSY = [
  "icons/Icon.tsx",
  "components/Avatar.tsx",
  "components/Button.tsx",
  "components/Chip.tsx",
  "components/Composer.tsx",
  "components/FactLine.tsx",
  "components/Message.tsx",
  "components/PresenceBadge.tsx",
  "components/Select.tsx",
  "components/Tip.tsx",
];

interface Event {
  kind: string;
  fnLoc?: { start: { line: number } } | null;
  detail?: { reason?: string; options?: { reason?: string } };
}

// The compiler leaves out what it can't follow (a ref written while rendering, a loop's counter read later) and says so
// to its logger alone: the build passes, and that part draws all of itself again each time.
test("React Compiler leaves out none of the kit's busiest parts", async () => {
  const require = createRequire(import.meta.url);
  const babel = require("@babel/core") as {
    transformAsync: (code: string, options: object) => Promise<unknown>;
  };
  const compiler = require.resolve("babel-plugin-react-compiler");
  const left: string[] = [];
  let compiled = 0;
  for (const file of BUSY) {
    const url = new URL(`../../../packages/ui/src/${file}`, import.meta.url);
    const logEvent = (_file: string, event: Event) => {
      if (event.kind === "CompileSuccess") compiled += 1;
      else if (/Error|Skip/.test(event.kind) && !event.detail?.reason?.includes("use no memo"))
        left.push(
          `${file}:${event.fnLoc?.start.line}: ${event.detail?.reason ?? event.detail?.options?.reason ?? event.kind}`,
        );
    };
    await babel.transformAsync(await Bun.file(url).text(), {
      filename: file,
      babelrc: false,
      configFile: false,
      parserOpts: { plugins: ["typescript", "jsx"] },
      plugins: [[compiler, { logger: { logEvent } }]],
    });
  }
  expect(left).toEqual([]);
  expect(compiled).toBeGreaterThan(BUSY.length);
}, 30_000);
