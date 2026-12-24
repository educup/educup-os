/**
 * What each stylesheet that arrives late restyles, with a long diff open. The app asks for the other pages' code and
 * styles once it is idle: a sheet that comes in makes the browser style everything on the page again, and a code session
 * showing 3,000 changed lines is the largest page there is.
 *
 *   bun scripts/ui-bench-sheets.ts [--whole] [--lines 3000] [--files 1] [--cpu 1] [--runs 3] [--dist <a built page>]
 *     [--keep]
 *
 * Which page, which seed: the web app's own code session (`/org/…/code/…`, "Everything since main" pressed), on the
 * stories' fake server, so there is no seeded folder and no server to start. It is `apps/web/stories/bench/diff.tsx`,
 * built here with the app's own Vite config (about two minutes; `--keep` leaves it and says where, for `--dist`).
 *
 * The diff leaves its lines out of sight unstyled (`.artifact-lines`), so a sheet restyles about a thousand elements.
 * `--whole` styles them all, as a page that skips nothing does: that is the second a slowed page was held for.
 *
 * Each line is a stylesheet as the page parsed it: when, counted from the press that opened the diff, how long parsing
 * took, and the style pass right after it, with how many elements it went through. A pass of about as many elements as
 * the page has is the sheet restyling all of it. The last line adds those passes up. Times are the main thread's in
 * Chrome's own trace; `--cpu 4` slows the page as `ui-bench.ts` does, and counts some of its waiting as work.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { findChrome, launch } from "./geometry/check";

const { values: flags } = parseArgs({
  options: {
    lines: { type: "string", default: "3000" },
    files: { type: "string", default: "1" },
    cpu: { type: "string", default: "1" },
    runs: { type: "string", default: "3" },
    whole: { type: "boolean", default: false },
    dist: { type: "string" },
    keep: { type: "boolean", default: false },
  },
});
const WEB = join(import.meta.dir, "../apps/web");
const PAGE = "stories/bench/diff.html";
/** How long the app is left to ask for everything it asks for by itself, after the diff opens. */
const WATCH_MS = 9_000;

const work = mkdtempSync(join(os.tmpdir(), "ui-bench-sheets-"));
const dist = flags.dist ? resolve(flags.dist) : join(work, "dist");
if (!flags.dist) {
  console.log("building the page…");
  const build = Bun.spawnSync(
    ["bunx", "vite", "build", "--config", "stories/bench/vite.config.ts", "--outDir", dist, "--emptyOutDir"],
    { cwd: WEB, stdout: "ignore", stderr: "pipe" },
  );
  if (build.exitCode !== 0) {
    console.error(build.stderr.toString());
    process.exit(1);
  }
}
if (!existsSync(join(dist, PAGE))) {
  console.error(`no ${PAGE} in ${dist}`);
  process.exit(2);
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const file = Bun.file(join(dist, new URL(request.url).pathname));
    return (await file.exists()) ? new Response(file) : new Response(null, { status: 404 });
  },
});
const browser = await launch(findChrome(), join(work, "chrome"), false, false);

interface TraceEvent {
  name: string;
  ph: string;
  ts: number;
  dur?: number;
  args?: { elementCount?: number; data?: { styleSheetUrl?: string } };
}

async function once() {
  const { send, on } = browser;
  const { targetId } = await send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
  const cdp = <T = Record<string, never>>(method: string, params: object = {}) => send<T>(method, params, sessionId);
  const run = async <T>(expression: string) =>
    (await cdp<{ result: { value: T } }>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }))
      .result.value;
  const until = async (expression: string) => {
    for (let i = 0; i < 600; i++) {
      if (await run<boolean>(`Boolean(${expression})`)) return;
      await Bun.sleep(50);
    }
    throw new Error(`never: ${expression}`);
  };
  await cdp("Page.enable");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp("Page.navigate", {
    url: `${server.url}${PAGE}?lines=${flags.lines}&files=${flags.files}`,
  });
  const all = `document.querySelector(".code-vcs__row--all")`;
  await until(all);
  if (flags.whole)
    await run(
      `document.head.append(Object.assign(document.createElement("style"), { textContent: ".artifact-lines{content-visibility:visible!important}" }))`,
    );
  await cdp("Emulation.setCPUThrottlingRate", { rate: Number(flags.cpu) });

  const events: TraceEvent[] = [];
  on("Tracing.dataCollected", (said: { value: TraceEvent[] }) => events.push(...said.value));
  const ended = new Promise((ok) => on("Tracing.tracingComplete", ok));
  await cdp("Tracing.start", { transferMode: "ReportEvents", categories: "devtools.timeline,blink.user_timing" });
  await run(`performance.mark("bench-press"), ${all}.click()`);
  await Bun.sleep(WATCH_MS);
  const elements = await run<number>(`document.querySelectorAll("*").length`);
  await cdp("Tracing.end");
  await ended;
  await send("Target.closeTarget", { targetId });

  const press = events.find((e) => e.name === "bench-press")?.ts ?? 0;
  const passes = events.filter((e) => e.name === "UpdateLayoutTree" && e.ph === "X").sort((a, b) => a.ts - b.ts);
  // Sheets that come in together are followed by one pass: it is counted once.
  const counted = new Set<TraceEvent>();
  const ms = (us = 0) => (us / 1000).toFixed(1).padStart(7);
  for (const sheet of events.filter((e) => e.name === "ParseAuthorStyleSheet").sort((a, b) => a.ts - b.ts)) {
    const pass = passes.find((p) => p.ts >= sheet.ts);
    const name = sheet.args?.data?.styleSheetUrl?.split("/").at(-1) || "(inline)";
    const after = !pass
      ? "no pass after it"
      : counted.has(pass)
        ? "the same pass"
        : `${ms(pass.dur)} ms, ${pass.args?.elementCount} elements`;
    if (pass) counted.add(pass);
    console.log(`${ms(sheet.ts - press)} ms  ${name.padEnd(40)} parsed in${ms(sheet.dur)} ms | then styled ${after}`);
  }
  const total = [...counted].reduce((sum, p) => sum + (p.dur ?? 0), 0);
  console.log(`${elements} elements on the page, ${ms(total).trim()} ms of style after ${counted.size} arrivals\n`);
}

try {
  for (let i = 0; i < Number(flags.runs); i++) await once();
} finally {
  browser.close(9);
  await server.stop(true);
  if (flags.keep && !flags.dist) console.log(`the page is kept in ${dist}`);
  // Chrome writes to its folder for a moment after it is told to end.
  const own = flags.keep && !flags.dist ? join(work, "chrome") : work;
  for (let i = 0; existsSync(own) && i < 20; i++) {
    try {
      rmSync(own, { recursive: true, force: true });
    } catch {}
    await Bun.sleep(150);
  }
}
