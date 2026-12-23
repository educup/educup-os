/**
 * `bun test --preload ./scripts/compiled/preload.ts <files>`: the tests draw the web app as its build makes it, through
 * React Compiler. Without it they draw the source as written, where a component says everything anew each time it
 * draws; compiled, it keeps an answer for as long as what it was made from is the same, and one made from something
 * the code doesn't name (the time now) stays for good.
 */
import { plugin } from "bun";
import { compiled, SOURCES } from "./compile";

plugin({
  name: "react-compiler",
  setup(build) {
    build.onLoad({ filter: SOURCES }, async ({ path }) => ({
      contents: await compiled(path),
      loader: path.endsWith("x") ? "tsx" : "ts",
    }));
  },
});
