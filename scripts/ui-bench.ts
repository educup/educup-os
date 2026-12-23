/**
 * The web app measured as a person uses it, on a busy workspace: the built app in headless Chrome against a server on a
 * seeded folder (apps/server/scripts/perf/seed.ts), its CPU slowed so a fast computer reads as an ordinary laptop.
 *
 *   bun run --cwd apps/web build
 *   bun scripts/ui-bench.ts <seeded folder> [--out <json>] [--against <json>] [--runs 3] [--cpu 4] [--only <text>]
 *     [--latency <ms>] [--through <https address>] [--profile <folder>] [--dist <dir>] [--components]
 *
 * Each step is done `--runs` times and its median kept: how long until the screen shows what was asked (`ms`), the
 * main thread's work on it (`work`: script, style and layout), the frames it held for over 50 ms (`blocked`), the
 * requests it made and the bytes they answered. `--latency` makes every request wait that long, as a server far away
 * does. `--through` opens the app at that address, an HTTP/2 proxy in front of the bench's server (production has one, and a
 * browser asks for six things at once without it). `--against` prints an earlier file's numbers beside. `--profile` keeps
 * each step's CPU profile, for DevTools. The folder is copied first, so every run starts from the same data.
 * `--components` counts the React components each step renders instead (mounted or drawn again), by name in `--out`:
 * counting takes time of its own, so its times say nothing. Names are whole in a build with `--minify false`.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { findChrome, launch } from "./geometry/check";

const { values: flags, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    out: { type: "string" },
    against: { type: "string" },
    runs: { type: "string", default: "3" },
    cpu: { type: "string", default: "4" },
    latency: { type: "string", default: "0" },
    through: { type: "string" },
    only: { type: "string" },
    profile: { type: "string" },
    dist: { type: "string" },
    components: { type: "boolean", default: false },
  },
});
const seeded = positionals[0];
if (!seeded || !existsSync(join(seeded, "seed.json"))) {
  console.error("usage: bun scripts/ui-bench.ts <seeded folder> [--out f] [--against f] [--runs n] [--cpu n]");
  process.exit(2);
}
const RUNS = Number(flags.runs);
const ROOT = resolve(import.meta.dir, "..");

interface Cost {
  ms: number;
  work: number;
  /** The part of `work` that is JavaScript. */
  script: number;
  blocked: number;
  requests: number;
  kb: number;
  /** With `--components`: how many components rendered. */
  components: number;
}
type Results = Record<string, Cost>;

/**
 * Runs in the page before anything else: React tells the hook of its developer tools about each commit, and a component
 * is counted when it was mounted in it or its function ran again. What React skipped keeps the same child as before.
 */
function countRenders() {
  interface Fiber {
    tag: number;
    flags: number;
    // biome-ignore lint/suspicious/noExplicitAny: React's own shapes, a component's type in each of its wrappers
    type: any;
    child: Fiber | null;
    sibling: Fiber | null;
    alternate: Fiber | null;
  }
  const page = window as unknown as { __rendered: Record<string, number>; __REACT_DEVTOOLS_GLOBAL_HOOK__: object };
  page.__rendered = {};
  // Functions, classes, forwarded refs and memoized functions (a memo around anything else counts as what it holds).
  const component = new Set([0, 1, 11, 15]);
  const PERFORMED_WORK = 1;
  const walk = (first: Fiber, mounted: boolean) => {
    for (let fiber: Fiber | null = first; fiber; fiber = fiber.sibling) {
      const fresh = mounted || fiber.alternate === null;
      if (component.has(fiber.tag) && (fresh || fiber.flags & PERFORMED_WORK)) {
        const type = fiber.type?.render ?? fiber.type?.type ?? fiber.type;
        const name = fiber.type?.displayName || type?.displayName || type?.name || "(no name)";
        page.__rendered[name] = (page.__rendered[name] ?? 0) + 1;
      }
      if (fiber.child && (fresh || fiber.child !== fiber.alternate?.child)) walk(fiber.child, fresh);
    }
  };
  page.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    onCommitFiberRoot: (_id: number, root: { current: Fiber }) => walk(root.current, root.current.alternate === null),
    onCommitFiberUnmount: () => {},
    onPostCommitFiberRoot: () => {},
  };
}

const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0;

// ── The server, on a copy of the folder ──
const work = mkdtempSync(join(os.tmpdir(), "ui-bench-"));
const data = join(work, "data");
cpSync(seeded, data, { recursive: true });
const base = /^PUBLIC_URL=(.*)$/m.exec(readFileSync(join(data, ".env"), "utf8"))?.[1] ?? "http://127.0.0.1:4310";
const seed = JSON.parse(readFileSync(join(data, "seed.json"), "utf8")) as Record<string, string>;
const server = Bun.spawn(
  [process.execPath, "--no-env-file", join(ROOT, "apps/server/src/native.ts"), "--until-stdin-ends", "--data", data],
  {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      LOG_LEVEL: "warn",
      WEB_DIR: resolve(flags.dist ?? join(ROOT, "apps/web/dist")),
    },
    stdin: "pipe",
    stdout: "ignore",
    stderr: "inherit",
  },
);
let browser: Awaited<ReturnType<typeof launch>> | undefined;
async function stop(code: number): Promise<never> {
  browser?.close(9);
  server.stdin.end();
  await server.exited;
  // Windows holds a file until every process that had it open is gone, a moment after they are killed.
  for (let i = 0; existsSync(work) && i < 60; i++) {
    try {
      rmSync(work, { recursive: true, force: true });
    } catch {
      await Bun.sleep(500);
    }
  }
  process.exit(code);
}

async function main() {
  for (let i = 0; ; i++) {
    if (server.exitCode !== null || i > 360) throw new Error("the server didn't start");
    const ok = await fetch(`${base}/api/health`).then(
      (r) => r.ok,
      () => false,
    );
    if (ok) break;
    await Bun.sleep(500);
  }
  const key = readFileSync(join(data, "owner-key"), "utf8").trim();
  const minted = await fetch(`${base}/api/auth/owner-key`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ key, name: "Ana Souza", email: "ana@example.com" }),
  });
  const { token } = (await minted.json()) as { token: string };
  const signed = await fetch(`${base}/api/auth/sign-in/one-time-token`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ token }),
  });
  /** Where the browser opens the app: the server itself, or the proxy in front of it. */
  const site = flags.through?.replace(/\/$/, "") ?? base;
  const cookies = signed.headers.getSetCookie().map((c) => {
    const [pair = ""] = c.split(";");
    const at = pair.indexOf("=");
    return { name: pair.slice(0, at), value: pair.slice(at + 1), url: site };
  });
  // A server that has only just started turns some requests away.
  const ask = async <T>(path: string, tries = 20): Promise<T> => {
    const r = await fetch(`${base}/api/app/organizations/${seed.orgId}${path}`, {
      headers: { cookie: cookies.map((c) => `${c.name}=${c.value}`).join("; ") },
    });
    if (r.ok) return (await r.json()) as T;
    if (tries === 0) throw new Error(`${path}: ${r.status} ${await r.text()}`);
    await Bun.sleep(500);
    return ask<T>(path, tries - 1);
  };

  // ── The browser ──
  browser = await launch(findChrome(), join(work, "chrome"));
  const { send, on } = browser;
  const { targetId } = await send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
  const cdp = <T = Record<string, never>>(method: string, params: object = {}) => send<T>(method, params, sessionId);
  await cdp("Page.enable");
  await cdp("Runtime.enable");
  await cdp("Network.enable");
  await cdp("Performance.enable", { timeDomain: "threadTicks" });
  // The proxy's certificate is its own.
  if (flags.through) await cdp("Security.setIgnoreCertificateErrors", { ignore: true });
  await cdp("Network.setCookies", { cookies });
  await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp("Emulation.setCPUThrottlingRate", { rate: Number(flags.cpu) });
  const latency = Number(flags.latency);
  if (latency > 0)
    await cdp("Network.emulateNetworkConditions", {
      offline: false,
      latency,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
  // Frames held over 50 ms, as they come.
  await cdp("Page.addScriptToEvaluateOnNewDocument", {
    source: `window.__long = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long += e.duration - 50; }).observe({ type: "longtask", buffered: true });`,
  });
  if (flags.components)
    await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(${countRenders.toString()})()` });
  let requests = 0;
  let bytes = 0;
  on("Network.requestWillBeSent", (_p, s) => {
    if (s === sessionId) requests += 1;
  });
  on("Network.loadingFinished", (p, s) => {
    if (s === sessionId) bytes += Number(p.encodedDataLength ?? 0);
  });

  const run = async <T>(expression: string): Promise<T> => {
    const r = await cdp<{ result: { value: T }; exceptionDetails?: { exception?: { description?: string } } }>(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
    );
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "evaluate failed");
    return r.result.value;
  };
  /** The page's main thread, in ms: what it ran, styled and laid out so far. */
  const spent = async () => {
    const { metrics } = await cdp<{ metrics: { name: string; value: number }[] }>("Performance.getMetrics");
    const of = (name: string) => metrics.find((m) => m.name === name)?.value ?? 0;
    const script = of("ScriptDuration") * 1000;
    return { script, all: script + (of("LayoutDuration") + of("RecalcStyleDuration")) * 1000 };
  };
  const rendered = () => run<Record<string, number>>("window.__rendered ?? {}");
  /** `done` (an expression) true, and that frame drawn: how long since `at`, on the page's clock. */
  const until = (done: string, at = "performance.now()", limit = 60_000) =>
    run<number>(`new Promise((ok, fail) => {
      const at = ${at};
      const look = () => {
        if (${done}) return requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => ok(performance.now() - at); c.port2.postMessage(0); });
        if (performance.now() - at > ${limit}) return fail(new Error("never: " + ${JSON.stringify(done)}));
        requestAnimationFrame(look);
      };
      look();
    })`);
  const quiet = async () => {
    let last = -1;
    for (let i = 0; i < 40 && last !== requests; i++) {
      last = requests;
      await Bun.sleep(400);
    }
  };

  const raw: Record<string, Cost[]> = {};
  /** With `--components`: each step's components by name, in its last run. */
  const names: Record<string, [string, number][]> = {};
  /** One thing a person does: `act` starts it and answers how long the screen took. */
  const step = async (name: string, act: () => Promise<number>, prepare?: () => Promise<unknown>) => {
    if (flags.only && !flags.only.split("|").some((part) => name.includes(part))) return;
    for (let i = 0; i < RUNS; i++) {
      await prepare?.();
      await quiet();
      await cdp("HeapProfiler.collectGarbage");
      const keep = flags.profile && i === RUNS - 1;
      if (keep) {
        await cdp("Profiler.enable");
        await cdp("Profiler.setSamplingInterval", { interval: 250 });
        await cdp("Profiler.start");
      }
      if (flags.components) await run("window.__rendered && (window.__rendered = {})");
      const before = { spent: await spent(), long: await run<number>("window.__long ?? 0"), requests, bytes };
      const ms = await act();
      // What it goes on doing once shown is its cost too.
      await quiet();
      const now = { spent: await spent(), long: await run<number>("window.__long ?? 0") };
      if (keep) {
        const { profile } = await cdp<{ profile: object }>("Profiler.stop");
        mkdirSync(flags.profile as string, { recursive: true });
        const file = `${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.cpuprofile`;
        writeFileSync(join(flags.profile as string, file), JSON.stringify(profile));
      }
      // A page loaded anew counts from nothing.
      const fresh = now.spent.all < before.spent.all;
      const drawn = Object.entries(flags.components ? await rendered() : {}).sort((a, b) => b[1] - a[1]);
      if (flags.components) names[name] = drawn;
      const kept = raw[name] ?? [];
      raw[name] = kept;
      kept.push({
        ms,
        work: fresh ? now.spent.all : now.spent.all - before.spent.all,
        script: fresh ? now.spent.script : now.spent.script - before.spent.script,
        blocked: fresh ? now.long : now.long - before.long,
        requests: requests - before.requests,
        kb: (bytes - before.bytes) / 1024,
        components: drawn.reduce((sum, [, n]) => sum + n, 0),
      });
    }
  };

  const org = `/org/${seed.orgId}`;
  const busiest = seed.channelId ?? seed.generalId;
  const channels = await ask<{ id: string; name: string }[] | { channels: { id: string; name: string }[] }>(
    "/channels",
  );
  const list = Array.isArray(channels) ? channels : channels.channels;
  const [one, two, ...others] = list.filter((c) => c.id !== busiest);
  if (!one || !two) throw new Error("the seed has too few channels");
  const open = async (path: string, done: string) => {
    await cdp("Page.navigate", { url: site + path });
    await Bun.sleep(50);
    return until(done, "0");
  };
  // Seen ones: the conversations kept warm behind the one on screen hold theirs too.
  const messages =
    "[...document.querySelectorAll('article[data-message-id]')].filter((a) => a.checkVisibility()).length > 5";
  /** The channel's own messages: its name is on the bar over them. */
  const inChannel = (id: string) => {
    const name = list.find((c) => c.id === id)?.name ?? "";
    return `[...document.querySelectorAll('.channel__header')].some((h) => h.checkVisibility() && h.innerText.includes(${JSON.stringify(name)})) && ${messages}`;
  };
  const at = (path: string) => `location.pathname === ${JSON.stringify(path)}`;
  const follow = async (path: string, done: string) => {
    // A row out of the sidebar's window is brought into it first.
    await run(
      `(() => { const a = document.querySelector('a[href="${path}"]'); a?.scrollIntoView({ block: "center" }); })()`,
    );
    await run(
      `(() => { window.__at = performance.now(); const a = document.querySelector('a[href="${path}"]'); if (a) a.click(); else { history.pushState({}, "", ${JSON.stringify(path)}); dispatchEvent(new PopStateEvent("popstate")); } })()`,
    );
    return until(`${at(path)} && ${done}`, "window.__at");
  };
  const c = (id: string) => `${org}/c/${id}`;

  // ── What a person does ──
  await step(
    "open the app, nothing kept",
    () => open(c(busiest as string), messages),
    async () => {
      await cdp("Network.clearBrowserCache");
      await cdp("Storage.clearDataForOrigin", {
        origin: site,
        storageTypes: "indexeddb,local_storage,cache_storage,service_workers",
      });
      await cdp("Page.navigate", { url: "about:blank" });
    },
  );
  await step(
    "open the app again",
    () => open(c(busiest as string), messages),
    () => cdp("Page.navigate", { url: "about:blank" }),
  );
  if (flags.only) await open(c(busiest as string), messages);
  let next = 0;
  await step("open a channel, first time", () => {
    const id = others[next++ % others.length]?.id as string;
    return follow(c(id), inChannel(id));
  });
  await follow(c(one.id), inChannel(one.id));
  await step(
    "switch to a channel just seen",
    () => follow(c(two.id), inChannel(two.id)),
    () => follow(c(one.id), inChannel(one.id)),
  );
  await step(
    "switch to the busiest channel",
    () => follow(c(busiest as string), inChannel(busiest as string)),
    () => follow(c(one.id), inChannel(one.id)),
  );
  await follow(c(busiest as string), inChannel(busiest as string));
  await step("type 40 letters", async () => {
    await run(`document.querySelector('[contenteditable="true"], .composer textarea, textarea')?.focus()`);
    const start = await run<number>("performance.now()");
    for (const letter of "the quick brown fox jumps over a lazy dog") {
      await cdp("Input.insertText", { text: letter });
      await run("new Promise((ok) => requestAnimationFrame(() => ok(1)))");
    }
    return (await run<number>("performance.now()")) - start;
  });
  await step("scroll up 12 screens", async () => {
    const start = await run<number>("performance.now()");
    for (let i = 0; i < 12; i++) {
      await cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x: 800, y: 450, deltaX: 0, deltaY: -700 });
      await run("new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok(1))))");
    }
    return (await run<number>("performance.now()")) - start;
  });
  const pages: [string, string, string][] = [
    ["open Home", `${org}/home`, "document.querySelector('main')?.innerText.length > 80"],
    ["open Tasks", `${org}/issues`, "document.querySelectorAll('[data-card]').length > 5"],
    ["open Agents", `${org}/agents`, "document.querySelector('main')?.innerText.length > 80"],
    ["open Drive", `${org}/drive`, "document.querySelector('main')?.innerText.length > 80"],
    ["open Threads", `${org}/threads`, "document.querySelectorAll('.thread-row').length > 3"],
    ["open Inbox", `${org}/notifications`, "document.querySelector('main')?.innerText.length > 40"],
    ["open Calendar", `${org}/calendar`, "document.querySelector('main')?.innerText.length > 80"],
    ["open Settings", `${org}/settings`, "document.querySelector('main')?.innerText.length > 80"],
  ];
  for (const [name, path, done] of pages)
    await step(
      name,
      () => follow(path, done),
      () => follow(c(one.id), inChannel(one.id)),
    );
  await follow(c(one.id), inChannel(one.id));
  await step(
    "open the command menu",
    async () => {
      await run("window.__at = performance.now()");
      for (const type of ["keyDown", "keyUp"])
        await cdp("Input.dispatchKeyEvent", {
          type,
          key: "k",
          code: "KeyK",
          windowsVirtualKeyCode: 75,
          modifiers: 2,
        });
      return until("document.querySelector('[role=dialog] input, .ac-cmd input')", "window.__at");
    },
    async () => {
      for (const type of ["keyDown", "keyUp"])
        await cdp("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    },
  );
  const results: Results = {};
  for (const [name, list] of Object.entries(raw)) {
    const of = (k: keyof Cost) => Math.round(median(list.map((r) => r[k])) * 10) / 10;
    results[name] = {
      ms: of("ms"),
      work: of("work"),
      script: of("script"),
      blocked: of("blocked"),
      requests: of("requests"),
      kb: of("kb"),
      components: of("components"),
    };
  }
  const memory = await run<number>("performance.memory?.usedJSHeapSize ?? 0");
  const old = flags.against ? (JSON.parse(readFileSync(flags.against, "utf8")) as { results: Results }).results : {};
  const cell = (now: number, was: number | undefined) =>
    was === undefined ? `${Math.round(now)}` : `${Math.round(was)} → ${Math.round(now)}`;
  console.log(
    `| Step | Shown, ms | Main thread, ms | Script, ms | Blocked, ms | Requests | KB |${flags.components ? " Components |" : ""}\n| --- | --- | --- | --- | --- | --- | --- |${flags.components ? " --- |" : ""}`,
  );
  for (const [name, r] of Object.entries(results)) {
    const w = old[name];
    console.log(
      `| ${name} | ${cell(r.ms, w?.ms)} | ${cell(r.work, w?.work)} | ${cell(r.script, w?.script)} | ${cell(r.blocked, w?.blocked)} | ${cell(r.requests, w?.requests)} | ${cell(r.kb, w?.kb)} |${flags.components ? ` ${cell(r.components, w?.components)} |` : ""}`,
    );
  }
  console.log(`\nJS heap at the end: ${Math.round(memory / 1048576)} MB. CPU ×${flags.cpu} slower, median of ${RUNS}.`);
  if (flags.out)
    writeFileSync(
      flags.out,
      `${JSON.stringify({ cpu: flags.cpu, runs: RUNS, results, ...(flags.components ? { names } : {}) }, null, 2)}\n`,
    );
}

main().then(
  () => stop(0),
  (error) => {
    console.error(error);
    return stop(1);
  },
);
