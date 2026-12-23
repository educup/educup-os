/**
 * `bun run test:compiled [files]`: some of the web's tests, run through React Compiler as the site is built (see
 * `preload.ts`). Every module is compiled first, once, over the cores; then the tests run beside each other. CI runs
 * the suites below; the others run as written, which is faster and says the same of all but a kept answer.
 */
import { cpus } from "node:os";
import { join } from "node:path";
import { Glob } from "bun";
import { compiled, ROOT, SOURCES } from "./compile";

/** Where an answer kept too long shows: times, lists that change with events, menus, a message's row, the chat box. */
const SUITES = [
  "ago",
  "paid-moment",
  "owner-page",
  "site-icon",
  "link-pills",
  "side-panel",
  "sidebar-list",
  "unreads",
  "notifications",
  "context-menu",
  "menu-right-click",
  "message-actions",
  "chat-looks",
  "chat-live",
  "chat-compose",
];

const workers = Math.max(1, Math.floor((cpus().length * 3) / 4));

/** Slice `k` of `n` of what the build compiles. */
async function compileSlice(k: number, n: number) {
  const files: string[] = [];
  for (const folder of ["apps/web", "packages/ui", "packages/client", "packages/live", "packages/tokens"])
    for await (const file of new Glob(`${folder}/src/**/*.{ts,tsx}`).scan(ROOT))
      if (!file.endsWith(".d.ts") && SOURCES.test(`/${file}`)) files.push(join(ROOT, file));
  for (const [i, file] of files.sort().entries()) if (i % n === k) await compiled(file);
}

const run = (args: string[]) =>
  Bun.spawn([process.execPath, ...args], { cwd: ROOT, stdio: ["ignore", "inherit", "inherit"] }).exited;

const slice = process.argv[2]?.match(/^--slice=(\d+)\/(\d+)$/);
if (slice) await compileSlice(Number(slice[1]), Number(slice[2]));
else {
  const asked = process.argv.slice(2);
  const began = performance.now();
  const made = await Promise.all(
    Array.from({ length: workers }, (_, k) => run([import.meta.path, `--slice=${k}/${workers}`])),
  );
  if (made.some((code) => code !== 0)) process.exit(1);
  console.log(`compiled in ${((performance.now() - began) / 1000).toFixed(1)} s`);
  const tests = asked.length ? asked : SUITES.map((name) => `./apps/web/test/${name}.test.tsx`);
  process.exit(await run(["test", `--parallel=${workers}`, "--preload", "./scripts/compiled/preload.ts", ...tests]));
}
