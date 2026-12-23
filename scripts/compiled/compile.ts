/**
 * The web's modules as its build makes them: through React Compiler (`apps/web/vite-react-compiler.ts`), each kept on
 * disk by what it says, so a module is compiled once however many test processes load it.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { shouldRunReactCompiler } from "../../apps/web/vite-react-compiler";

export const ROOT = join(import.meta.dir, "../..");
/** What the build compiles: the app's code and the packages' it takes in, never a test's own. */
export const SOURCES = /\/(?:apps\/web|packages\/[\w-]+)\/src\/.*\.tsx?$/;

const web = createRequire(join(ROOT, "apps/web/package.json"));
const compiler = web.resolve("babel-plugin-react-compiler");
const KEPT = join(ROOT, "node_modules/.cache/compiled-tests");
const version = (web("babel-plugin-react-compiler/package.json") as { version: string }).version;

type Babel = { transformAsync: (code: string, options: object) => Promise<{ code?: string | null } | null> };
let babel: Babel | undefined;

/** `path` compiled, or as it is when the build leaves it so. */
export async function compiled(path: string): Promise<string> {
  const code = readFileSync(path, "utf8");
  if (!shouldRunReactCompiler(path, code)) return code;
  const kept = join(KEPT, Bun.hash(`${version}\n${relative(ROOT, path)}\n${code}`).toString(36));
  if (existsSync(kept)) return readFileSync(kept, "utf8");
  babel ??= web("@babel/core") as Babel;
  const built = await babel.transformAsync(code, {
    filename: path,
    configFile: false,
    babelrc: false,
    parserOpts: { plugins: path.endsWith("x") ? ["typescript", "jsx"] : ["typescript"] },
    // Said of a file past 500 KB on every run otherwise.
    compact: false,
    // The preset's own options in `vite.config.ts`: none.
    plugins: [[compiler, {}]],
  });
  const out = built?.code ?? code;
  mkdirSync(KEPT, { recursive: true });
  // Whole or not there: another process may be reading it.
  const whole = `${kept}.${process.pid}`;
  writeFileSync(whole, out);
  renameSync(whole, kept);
  return out;
}
