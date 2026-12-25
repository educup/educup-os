/**
 * The web app measured as a person uses it, on a busy workspace: the built app in headless Chrome against a server on a
 * seeded folder (apps/server/scripts/perf/seed.ts), its CPU slowed so a fast computer reads as an ordinary laptop.
 *
 *   bun run --cwd apps/web build
 *   bun scripts/ui-bench.ts <seeded folder> [--out <json>] [--against <json>] [--runs 3] [--cpu 4] [--only <text>]
 *     [--latency <ms>] [--through <https address>] [--profile <folder>] [--work 180] [--dist <dir>] [--components]
 *
 * Each step is done `--runs` times and its median kept: how long until the screen shows what was asked (`ms`), the
 * main thread's work on it (`work`: script, style and layout), the frames it held for over 50 ms (`blocked`), the
 * requests it made and the bytes they answered. `--latency` makes every request wait that long, as a server far away
 * does. `--through` opens the app at that address, an HTTP/2 proxy in front of the bench's server (production has one, and a
 * browser asks for six things at once without it). `--against` prints an earlier file's numbers beside. `--profile` keeps
 * each step's CPU profile, for DevTools, and how many of each request it made. The folder is copied first, so every run
 * starts from the same data.
 *
 * The last steps are the app open while things happen: messages arriving, agents at work, and nothing at all. Their
 * server is apps/server/scripts/perf/serve.ts, the same one with a way for this script to write messages and send an
 * agent's events. `ms` there is from the last thing sent until the screen shows it, and `--only live` runs just them.
 * `--work` is how long the agents of "live: five
 * agents at work" take, in seconds. The quiet ones count the main thread's wakeups too: the tasks it ran, the timers and the frames among them.
 * "send:" and "message:" are the path of a message as its writer feels it, from the key or the press until the screen
 * answers: `--cpu 4 --latency 90 --only "send:|message:"` is an ordinary laptop far from the server.
 *
 * Compare `work` between two builds with `--cpu 1`. Chrome slows a page by making its thread wait, and some runs count
 * that wait as work: the same 100 messages read 4 s in one run at `--cpu 4` and 19 s in another, and 1 s in each at 1.
 *
 * `--components` counts the React components each step renders instead (mounted or drawn again), by name in `--out`:
 * counting takes time of its own, so its times say nothing. Names are whole in a build with `--minify false`.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { BenchAnswer, BenchAsk, BenchPost } from "../apps/server/scripts/perf/serve";
import { gatherStatistics } from "../apps/server/scripts/perf/statistics";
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
    work: { type: "string", default: "180" },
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
  /** Only the quiet steps: what woke the main thread. */
  tasks?: number;
  timers?: number;
  frames?: number;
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
gatherStatistics(data);
const base = /^PUBLIC_URL=(.*)$/m.exec(readFileSync(join(data, ".env"), "utf8"))?.[1] ?? "http://127.0.0.1:4310";
const seed = JSON.parse(readFileSync(join(data, "seed.json"), "utf8")) as Record<string, string>;
const asked = new Map<number, { ok: (id: string) => void; fail: (e: Error) => void }>();
const server = Bun.spawn([process.execPath, "--no-env-file", join(ROOT, "apps/server/scripts/perf/serve.ts"), data], {
  env: {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    LOG_LEVEL: "warn",
    WEB_DIR: resolve(flags.dist ?? join(ROOT, "apps/web/dist")),
  },
  stdin: "ignore",
  stdout: "ignore",
  stderr: "inherit",
  ipc(said: BenchAnswer) {
    if ("ready" in said) return;
    const waits = asked.get(said.id);
    asked.delete(said.id);
    if (said.error) waits?.fail(new Error(said.error));
    else waits?.ok(said.ok ?? "");
  },
});
let asks = 0;
/** Asks the server to make something happen in the workspace (serve.ts); a message answers with its id. */
const make = (what: BenchAsk extends infer A ? (A extends { id: number } ? Omit<A, "id"> : never) : never) =>
  new Promise<string>((ok, fail) => {
    const id = ++asks;
    asked.set(id, { ok, fail });
    server.send({ id, ...what });
  });
let browser: Awaited<ReturnType<typeof launch>> | undefined;
async function stop(code: number): Promise<never> {
  browser?.close(9);
  // At once: a stop of its own hands its jobs over first, and its folder is a copy that goes now.
  server.kill(9);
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
  browser = await launch(findChrome(), join(work, "chrome"), false, false);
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
  // The app's sockets as the page has them: when each frame came, and a line that can be cut (`__cut`).
  await cdp("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => { const Real = WebSocket, open = new Set(); let cut = false; window.__heard = [];
      window.__cut = (now) => { cut = now; if (now) for (const s of open) s.close(); };
      window.WebSocket = class extends Real { constructor(url, protocols) { super(cut ? "ws://127.0.0.1:9/" : url, protocols); open.add(this);
        this.addEventListener("message", (e) => { window.__heard.push([performance.now(), e.data]); });
        this.addEventListener("open", () => { window.__opened = performance.now(); });
        this.addEventListener("close", () => open.delete(this)); } }; })()`,
  });
  if (flags.components)
    await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(${countRenders.toString()})()` });
  let requests = 0;
  let bytes = 0;
  /** Each one of the step's, as "GET /path", ids left out: `--profile` keeps how many of each. */
  let sent: string[] = [];
  on("Network.requestWillBeSent", (p, s) => {
    if (s !== sessionId) return;
    requests += 1;
    const { method, url } = p.request as { method: string; url: string };
    sent.push(`${method} ${new URL(url).pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "…")}`);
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

  /** What woke the page's main thread between `start` and `stop`: its tasks, and the timers and frames among them. */
  const trace = (() => {
    type Event = { name: string; pid: number; tid: number; dur?: number; args?: { name?: string } };
    let events: Event[] = [];
    let done: (() => void) | undefined;
    on("Tracing.dataCollected", (p) => events.push(...(p.value as Event[])));
    on("Tracing.tracingComplete", () => done?.());
    return {
      async start() {
        events = [];
        await send("Tracing.start", {
          transferMode: "ReportEvents",
          traceConfig: {
            includedCategories: ["toplevel", "devtools.timeline", "disabled-by-default-devtools.timeline"],
          },
        });
      },
      async stop() {
        const all = new Promise<void>((ok) => {
          done = ok;
        });
        await send("Tracing.end");
        await all;
        // The page's thread is the one its timers and frames ran on, else the busiest renderer's main thread.
        const mains = events.filter((e) => e.name === "thread_name" && e.args?.name === "CrRendererMain");
        const of = (m: Event) => events.filter((e) => e.pid === m.pid && e.tid === m.tid);
        const page = mains.map(of).sort((a, b) => b.length - a.length)[0] ?? [];
        const count = (name: string) => page.filter((e) => e.name === name).length;
        return { tasks: count("RunTask"), timers: count("TimerFire"), frames: count("FireAnimationFrame") };
      },
    };
  })();

  const raw: Record<string, Cost[]> = {};
  /** With `--components`: each step's components by name, in its last run. */
  const names: Record<string, [string, number][]> = {};
  /** One thing a person does: `act` starts it and answers how long the screen took. */
  const step = async (
    name: string,
    act: () => Promise<number>,
    prepare?: () => Promise<unknown>,
    /** `settle`: how long its late work may take to start, in ms. `wakeups`: count what woke the main thread. */
    { settle = 0, wakeups = false }: { settle?: number; wakeups?: boolean } = {},
  ) => {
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
        sent = [];
      }
      if (wakeups) await trace.start();
      await run("(() => { window.__heard = []; })()");
      if (flags.components) await run("window.__rendered && (window.__rendered = {})");
      const before = { spent: await spent(), long: await run<number>("window.__long ?? 0"), requests, bytes };
      const ms = await act();
      // What it goes on doing once shown is its cost too.
      await Bun.sleep(settle);
      if (!wakeups) await quiet();
      const now = { spent: await spent(), long: await run<number>("window.__long ?? 0") };
      const woke = wakeups ? await trace.stop() : {};
      if (keep) {
        const { profile } = await cdp<{ profile: object }>("Profiler.stop");
        mkdirSync(flags.profile as string, { recursive: true });
        const file = join(flags.profile as string, name.replace(/[^a-z0-9]+/gi, "-").toLowerCase());
        writeFileSync(`${file}.cpuprofile`, JSON.stringify(profile));
        const each = Map.groupBy(sent, (r) => r);
        const lines = [...each].sort((a, b) => b[1].length - a[1].length).map(([r, all]) => `${all.length}  ${r}`);
        writeFileSync(`${file}.requests.txt`, `${lines.join("\n")}\n`);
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
        ...woke,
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
  /** Where a conversation's row is, brought into its list first. */
  const rowOf = (path: string) =>
    run<{ x: number; y: number }>(
      `(() => { const a = document.querySelector('.sidebar a[href="${path}"]'); a.scrollIntoView({ block: "center" }); const r = a.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    );
  const mouse = (type: string, at: { x: number; y: number }, more: object = {}) =>
    cdp("Input.dispatchMouseEvent", { type, ...at, ...more });
  const away = { x: 900, y: 450 };
  // As a hand does it: the pointer comes to the row, rests on it, presses, lets go. Timed from the click, and what was
  // asked for on the way counts as the step's.
  await step(
    "open a channel, the pointer first",
    async () => {
      const id = others[next++ % others.length]?.id as string;
      const row = await rowOf(c(id));
      await run(
        `addEventListener("click", () => { window.__at = performance.now(); }, { capture: true, once: true }); window.__at = null`,
      );
      for (const part of [0.5, 0.8, 1])
        await mouse("mouseMoved", { x: away.x + (row.x - away.x) * part, y: away.y + (row.y - away.y) * part });
      await Bun.sleep(200);
      const button = { button: "left", clickCount: 1 };
      await mouse("mousePressed", row, button);
      await Bun.sleep(80);
      await mouse("mouseReleased", row, button);
      return until(`${at(c(id))} && ${inChannel(id)}`, "window.__at ?? performance.now()");
    },
    () => mouse("mouseMoved", away),
  );
  // Down the list and back up without stopping: how many conversations the server is asked for by the way.
  await step(
    "cross the sidebar, down and up",
    async () => {
      const list = await run<{ x: number; top: number; bottom: number }>(
        `(() => { const r = document.querySelector("#app-nav").getBoundingClientRect(); return { x: r.x + r.width / 2, top: r.top + 40, bottom: Math.min(r.bottom, innerHeight) - 90 }; })()`,
      );
      const start = await run<number>("performance.now()");
      const rows = Math.floor((list.bottom - list.top) / 11);
      for (let i = 0; i <= rows * 2; i++) {
        const y = list.top + 11 * (i <= rows ? i : rows * 2 - i);
        await mouse("mouseMoved", { x: list.x, y });
        await Bun.sleep(16);
      }
      await mouse("mouseMoved", away);
      return (await run<number>("performance.now()")) - start;
    },
    () => mouse("mouseMoved", away),
  );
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
  // A thread in the panel beside its channel, from its line under the message it answers, and the panel closed.
  const threads = await ask<{ threads: { id: string; replyCount?: number }[] }>(`/channels/${busiest}/threads`).catch(
    () => ({ threads: [] }),
  );
  const [thread] = [...threads.threads].sort((a, b) => (b.replyCount ?? 0) - (a.replyCount ?? 0));
  const panel = "document.querySelector('.thread-panel .channel__messages article[data-message-id]')";
  const composer = "[...document.querySelectorAll('.thread-panel .ac-composer')].some((e) => e.checkVisibility())";
  const go = (path: string) =>
    run(
      `(() => { window.__at = performance.now(); history.pushState({}, "", ${JSON.stringify(path)}); dispatchEvent(new PopStateEvent("popstate")); })()`,
    );
  const closed = async () => {
    await go(c(busiest as string));
    return until(`!${panel} && ${messages}`, "window.__at");
  };
  const beside = async () => {
    await go(`${c(busiest as string)}?thread=${thread?.id}`);
    return until(`${panel} && ${composer}`, "window.__at");
  };
  if (thread) {
    await step("open a thread beside a channel", beside, closed);
    await step("close the thread", closed, beside);
    await closed();
  }
  // Direct messages: one never opened each time, then one kept.
  const dms = await run<string[]>(
    `[...new Set([...document.querySelectorAll('.sidebar a[href*="/dm/"]')].map((a) => a.getAttribute("href").split("?")[0]))]`,
  );
  let nextDm = 0;
  const inDm = `[...document.querySelectorAll('.dm-who')].some((h) => h.checkVisibility()) && ${messages}`;
  if (dms.length > RUNS) {
    await step(
      "open a direct message, first time",
      () => follow(dms[nextDm++ % dms.length] as string, inDm),
      () => follow(c(one.id), inChannel(one.id)),
    );
    await step(
      "switch to a direct message just seen",
      () => follow(dms[0] as string, inDm),
      () => follow(c(one.id), inChannel(one.id)),
    );
  }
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

  // ── What happens while the app is open ──
  const agents = (await ask<{ agents: { id: string }[] }>("/agents")).agents.map((a) => a.id);
  const people = (await ask<{ members: { userId: string }[] }>("/members")).members
    .map((m) => m.userId)
    .filter((id) => id.startsWith("bench_"));
  const LINES = [
    "ok, on it",
    "Quick update on the release: the migration ran fine on staging, the new billing screen is behind the flag, and the docs are in review. I'd like to cut the tag **tomorrow morning** unless someone objects.",
    "where are we on this?",
    "Here is the change:\n\n```ts\nexport function step(input: number): number {\n  return input * 2 + 1;\n}\n```\n\nSee https://example.com/notes for the details.",
    "nice, `merged`",
    "What I found:\n\n1. The list renders again on every key\n2. Pictures load at full size\n\n| Screen | Before | After |\n| --- | --- | --- |\n| Channel | 900 ms | 300 ms |",
  ];
  const ANSWER = Array.from(
    { length: 12 },
    (_, i) =>
      `## Part ${i + 1}\n\nThe slow part is the **first request**: it waits for the session, then the list, then the counts. Starting them together saves about a second.\n\n- one\n- two with \`code\`\n- three\n\n\`\`\`ts\nexport const part${i} = (n: number) => n * ${i};\n\`\`\``,
  ).join("\n\n");
  const orgId = seed.orgId as string;
  let said = 0;
  /** The next message of the workspace: people and agents by turns, short and long. */
  const say = (channelId: string, more: Partial<BenchPost> = {}) => {
    const n = said++;
    const who = n % 2 ? { userId: people[n % people.length] } : { agentId: agents[n % agents.length] };
    return make({ post: { orgId, channelId, body: `${LINES[n % LINES.length]} (${n})`, ...who, ...more } });
  };
  /**
   * `count` things, one every `every` ms, however long each takes to be written. Far enough apart for the slowed page to
   * be done with one before the next: a page that never catches up is busy all along, however little each one costs it.
   */
  const paced = async <T>(count: number, every: number, one: (i: number) => Promise<T>) => {
    const all: Promise<T>[] = [];
    for (let i = 0; i < count; i++) {
      all.push(one(i));
      await Bun.sleep(every);
    }
    return Promise.all(all);
  };
  const shown = (id: string) =>
    until(`document.querySelector('article[data-message-id="${id}"]')`, "performance.now()", 20_000);
  /** An agent's turn, as its run tells it: it thinks, runs code whose output comes in pieces, calls tools, writes, posts. */
  const turn = async (agentId: string, channelId: string, pieces: number, calls: number) => {
    const where = { channelId, threadId: null, agentId, runId: crypto.randomUUID() };
    const tell = (...events: object[]) => make({ events: events as never });
    await make({ status: { orgId, agentId } });
    await tell({ type: "agent.thinking", ...where }, { type: "agent.run", ...where, status: "running" });
    const code = { language: "python", source: "for i in range(200):\n    print(i)" };
    await tell({ type: "agent.tool", ...where, tool: "run_code", toolUseId: "code", code });
    for (let i = 0; i < pieces; i++) {
      await tell({ type: "agent.tool.output", ...where, toolUseId: "code", stream: "stdout", text: `line ${i}: ok\n` });
      await Bun.sleep(30);
    }
    await tell({ type: "agent.tool", ...where, tool: null, toolUseId: "code" });
    for (let i = 0; i < calls; i++) {
      const toolUseId = `call${i}`;
      await tell({
        type: "agent.tool",
        ...where,
        tool: "web_search",
        toolUseId,
        detail: `query ${i}`,
        said: "I look it up",
      });
      await Bun.sleep(120);
      await tell({ type: "agent.tool", ...where, tool: null, toolUseId });
      await Bun.sleep(60);
    }
    await tell({ type: "agent.typing", ...where });
    await Bun.sleep(1000);
    const id = await say(channelId, { agentId, userId: undefined, body: ANSWER, runId: where.runId });
    await tell({ type: "run.finished", ...where, status: "done" }, { type: "agent.idle", ...where });
    await make({ status: { orgId, agentId } });
    return id;
  };
  const onBusiest = async () => {
    if (!(await run<boolean>(at(c(busiest as string)))))
      await follow(c(busiest as string), inChannel(busiest as string));
  };
  /** On the busiest channel, with a few others opened before it, as in a day's work: the app keeps them warm. */
  const amongOthers = async () => {
    for (const { id } of others.slice(0, 4)) await follow(c(id), inChannel(id));
    await follow(c(busiest as string), inChannel(busiest as string));
  };
  /** The lists wait up to 5 s for more before they read again (`UNREAD_REFRESH_MS`, `UNREAD_SPREAD_MS`). */
  const LATE = { settle: 6000 };
  // What people open most: a channel others wrote in since. It opens at its first unread message, not at its end.
  const line = "[...document.querySelectorAll('.channel__unread')].some((e) => e.checkVisibility())";
  let visited = 0;
  /** A channel read to its end and left, with 40 messages from others since. */
  const missed = async () => {
    const id = others[visited++ % others.length]?.id as string;
    await follow(c(id), inChannel(id));
    await Bun.sleep(1500);
    await follow(c(one.id), inChannel(one.id));
    await paced(40, 20, () => say(id));
    await Bun.sleep(1500);
    return id;
  };
  let behind = "";
  const toTheLine = () => follow(c(behind), `${inChannel(behind)} && ${line}`);
  await step("open a channel with 40 unread messages, first time", toTheLine, async () => {
    behind = await missed();
    // The app opened anew: the channel isn't one it keeps.
    await open(c(one.id), messages);
  });
  await step("switch to a channel just seen, 40 unread messages in it", toTheLine, async () => {
    behind = await missed();
  });
  await step(
    "live: 30 messages in the channel on screen",
    async () => {
      // Every fifth one replies in the thread of the first.
      const root = say(busiest as string);
      const ids = await paced(29, 400, async (i) =>
        say(busiest as string, i % 5 === 2 ? { threadId: await root } : {}),
      );
      return shown(ids.at(-1) as string);
    },
    onBusiest,
    LATE,
  );
  await step(
    "live: 100 messages across other channels",
    async () => {
      await paced(100, 200, (i) => say(others[i % 20]?.id as string));
      return 0;
    },
    amongOthers,
    LATE,
  );
  await step(
    "live: an agent works and writes a long answer",
    async () => shown(await turn(agents[0] as string, busiest as string, 150, 12)),
    onBusiest,
    LATE,
  );
  await step(
    "live: five agents at once in different channels",
    async () => {
      const rooms = [busiest as string, ...others.slice(0, 4).map((o) => o.id)];
      const ids = await Promise.all(rooms.map((id, i) => turn(agents[i] as string, id, 60, 8)));
      return shown(ids[0] as string);
    },
    amongOthers,
    LATE,
  );
  /** Four thousand words as an agent writes them: headings, paragraphs, lists, blocks of code and a table. */
  const REPORT = [
    "# What the week showed",
    ...Array.from({ length: 34 }, (_, i) => {
      const words = `${LINES[1]} In part ${i + 1} we looked at what the **first request** waits for, and at \`readBoot\`. `;
      const code = `\`\`\`ts\n${Array.from({ length: 14 }, (_, k) => `export function part${i}Step${k}(input: number, by = ${k}): number {\n  return input * by + ${i}; // step ${k}\n}`).join("\n")}\n\`\`\``;
      const table = `| Screen | Before | After |\n| --- | --- | --- |\n${Array.from({ length: 30 }, (_, k) => `| Screen ${k} | ${900 - k} ms | ${300 - k} ms |`).join("\n")}`;
      return `## Part ${i + 1}\n\n${words.repeat(2)}\n\n- one, with [a link](https://example.com/${i})\n- two with \`code\`\n- three${i % 4 === 0 ? `\n\n${code}` : ""}${i % 11 === 5 ? `\n\n${table}` : ""}`;
    }),
  ].join("\n\n");
  /** When this message was drawn, on the page's own clock. */
  const drawnAt = async (id: string) => {
    const waited = await until(
      `document.querySelector('article[data-message-id="${id}"]')`,
      "(window.__asked = performance.now())",
      30_000,
    );
    return waited + (await run<number>("window.__asked"));
  };
  /** On the page's clock: from the socket's word of this message until it is drawn. */
  const landed = async (id: string) => {
    const drawn = await drawnAt(id);
    const heard = await run<number>(
      `window.__heard.find(([, d]) => d.includes('"message.created"') && d.includes("${id}"))?.[0] ?? 0`,
    );
    return drawn - heard;
  };
  await step(
    "live: a long answer lands",
    async () => {
      const where = { channelId: busiest as string, threadId: null, agentId: agents[0] as string };
      const run = { ...where, runId: crypto.randomUUID() };
      await make({
        events: [
          { type: "agent.run", ...run, status: "running" },
          { type: "agent.typing", ...run },
        ] as never,
      });
      await Bun.sleep(1500);
      const id = await say(where.channelId, {
        agentId: where.agentId,
        userId: undefined,
        body: REPORT,
        runId: run.runId,
      });
      return landed(id);
    },
    // Opened anew, at its end: an answer lands by its first line only for who is there.
    async () => {
      await follow(c(one.id), inChannel(one.id));
      await follow(c(busiest as string), inChannel(busiest as string));
    },
    LATE,
  );
  /** An agent's work as its events tell it for `ms`: calls one after the other, some with output, its line changing. */
  const atWork = async (agentId: string, channelId: string, threadId: string | null, ms: number) => {
    const where = { channelId, threadId, agentId, runId: crypto.randomUUID() };
    const tell = (...events: object[]) => make({ events: events as never });
    const until = Date.now() + ms;
    await tell({ type: "agent.thinking", ...where }, { type: "agent.run", ...where, status: "running" });
    for (let i = 0; Date.now() < until; i++) {
      if (i % 3 === 0) await make({ status: { orgId, agentId } });
      const toolUseId = `call${i}`;
      const said = i % 2 ? `Next I look at part ${i}` : undefined;
      if (i % 3 === 1) {
        const code = { language: "bash", source: `bun test part-${i}` };
        await tell({ type: "agent.tool", ...where, tool: "run_code", toolUseId, code, said });
        for (let k = 0; k < 12; k++) {
          await Bun.sleep(150);
          await tell({ type: "agent.tool.output", ...where, toolUseId, stream: "stdout", text: `line ${k}: ok\n` });
        }
      } else {
        await tell({ type: "agent.tool", ...where, tool: "web_search", toolUseId, detail: `query ${i}`, said });
        await Bun.sleep(1200);
      }
      await tell({ type: "agent.tool", ...where, tool: null, toolUseId });
      await Bun.sleep(600);
    }
    await tell({ type: "agent.typing", ...where });
    await Bun.sleep(1500);
    const id = await say(channelId, { agentId, userId: undefined, threadId, body: REPORT, runId: where.runId });
    await tell({ type: "run.finished", ...where, status: "done" }, { type: "agent.idle", ...where });
    await make({ status: { orgId, agentId } });
    return id;
  };
  let root = "";
  await step(
    "live: five agents at work",
    async () => {
      const [a, b, c, d, e] = agents as [string, string, string, string, string];
      const ms = Number(flags.work) * 1000;
      const [first] = await Promise.all([
        atWork(a, busiest as string, null, ms),
        atWork(b, busiest as string, null, ms),
        atWork(c, busiest as string, root, ms),
        atWork(d, others[0]?.id as string, null, ms),
        atWork(e, others[1]?.id as string, null, ms),
      ]);
      return shown(first);
    },
    async () => {
      await onBusiest();
      root ||= await say(busiest as string);
      await say(busiest as string, { threadId: root });
      const path = `${c(busiest as string)}?thread=${root}`;
      await run(
        `(() => { history.pushState({}, "", ${JSON.stringify(path)}); dispatchEvent(new PopStateEvent("popstate")); })()`,
      );
      await until(
        `document.querySelectorAll('article[data-message-id="${root}"]').length > 1`,
        "performance.now()",
        20_000,
      );
    },
    LATE,
  );
  if (root) await follow(c(busiest as string), inChannel(busiest as string));
  await step(
    "live: back after a gap with 300 messages",
    async () => {
      await run("window.__cut(true)");
      // The API alone: with the app's own files gone too, a part it loads as it needs it fails, which it takes for a
      // deploy and reloads.
      await cdp("Network.setBlockedURLs", { urls: ["*/api/*"] });
      const since = Date.now();
      let last = "";
      for (let i = 0; i < 300; i += 10) {
        const ids = await Promise.all(
          Array.from({ length: 10 }, (_, k) => say(k < 2 ? (busiest as string) : (others[(i + k) % 30]?.id as string))),
        );
        last = ids[1] as string;
      }
      // Longer than a gap the app takes for a blink (\`BRIEF_GAP_MS\`): from there on, ten minutes are the same to it.
      await Bun.sleep(Math.max(0, 12_000 - (Date.now() - since)));
      await cdp("Network.setBlockedURLs", { urls: [] });
      await run(`(() => { window.__cut(false); dispatchEvent(new Event("online")); })()`);
      const drawn = await drawnAt(last);
      return drawn - (await run<number>("window.__opened"));
    },
    onBusiest,
    // It reads again at a moment of its own within 5 s (`CATCH_UP_SPREAD_MS`), and then in two goes.
    { settle: 9000 },
  );
  const nothing = async () => {
    await Bun.sleep(30_000);
    return 0;
  };
  await step("live: 30 seconds with nothing happening", nothing, onBusiest, { wakeups: true });
  const hide = (hidden: boolean) =>
    run(
      `(() => { for (const [k, v] of [["visibilityState", "${hidden ? "hidden" : "visible"}"], ["hidden", ${hidden}]]) Object.defineProperty(document, k, { configurable: true, get: () => v }); document.dispatchEvent(new Event("visibilitychange")); })()`,
    );
  await step(
    "live: 30 seconds with the window hidden",
    nothing,
    async () => {
      await onBusiest();
      await hide(true);
    },
    { wakeups: true },
  );
  await hide(false);
  const worker = { channelId: busiest as string, threadId: null, agentId: agents[1] as string };
  await step(
    "live: 30 seconds with an agent at work",
    nothing,
    async () => {
      await onBusiest();
      const events = [
        { type: "agent.run", ...worker, runId: "0199d0a0-0000-7000-8000-000000000001", status: "running" },
      ];
      await make({ events: events as never });
    },
    { wakeups: true },
  );

  // ── A message written, and what is done to one ──
  const strike = async (key: string, code: string, windowsVirtualKeyCode: number, text?: string) => {
    for (const type of ["keyDown", "keyUp"])
      await cdp("Input.dispatchKeyEvent", {
        type,
        key,
        code,
        windowsVirtualKeyCode,
        ...(text && type === "keyDown" ? { text } : {}),
      });
  };
  /** Listens for each key and press as the browser stamped it: from there a person waits. */
  const listen = () =>
    run(`(() => { if (window.__given !== undefined) return; window.__given = 0;
      for (const type of ["keydown", "pointerdown"]) addEventListener(type, (e) => { window.__given = e.timeStamp; }, true); })()`);
  /**
   * From the key or the press `act` gives until the first frame with `done` in it is drawn. The page is watched from
   * before it: asked only once the key was given, it answers a frame or two late.
   */
  const felt = async (act: () => Promise<unknown>, done: string) => {
    await listen();
    // In place before the key goes: a page answers input ahead of what is asked of it over this line.
    await run(`(() => { window.__given = 0; window.__felt = new Promise((ok, fail) => {
      const from = performance.now();
      const look = () => {
        if (window.__given > 0 && ${done}) {
          const drawn = new MessageChannel();
          drawn.port1.onmessage = () => ok(performance.now() - window.__given);
          return drawn.port2.postMessage(0);
        }
        if (performance.now() - from > 20_000) return fail(new Error("never: " + ${JSON.stringify(done)}));
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    }); })()`);
    await act();
    return run<number>("window.__felt");
  };
  /** The middle of what `find` (an expression) gives, brought into view and pressed as a person's mouse does. */
  const press = async (find: string) => {
    const [x, y] = await run<[number, number]>(
      `(() => { const r = (${find}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`,
    );
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    for (const type of ["mousePressed", "mouseReleased"])
      await cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  };
  const box = "[...document.querySelectorAll('.channel__composer textarea')].find((e) => e.checkVisibility())";
  /** The writer in the box, empty. */
  const inBox = () =>
    run(`(() => { const e = ${box}; e.focus(); e.select(); if (e.value) document.execCommand("delete"); })()`);
  const rows = "[...document.querySelectorAll('article[data-message-id]')].filter((a) => a.checkVisibility())";
  let wrote = 0;
  /** Writes a message where the reader is; the expression that finds its row, and whether the server has it. */
  const write = async () => {
    await listen();
    await inBox();
    const text = `Note ${++wrote} of the bench, about the release`;
    await cdp("Input.insertText", { text: text.slice(0, -1) });
    // Its last letter by a key: a page hears its first one (audio, the keyboard's ways) long before a message goes.
    const last = text.slice(-1);
    await strike(last, `Key${last.toUpperCase()}`, last.toUpperCase().charCodeAt(0), last);
    await Bun.sleep(300);
    await run("new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok(1))))");
    const row = `[...document.querySelectorAll('article[data-message-id]')].findLast((a) => a.textContent.includes(${JSON.stringify(text)}))`;
    return { row, kept: `${row}?.dataset.messageId.startsWith("local-") === false` };
  };
  const enter = () => strike("Enter", "Enter", 13, "\r");
  const quietChannel = others.at(-1)?.id as string;
  const rooms: [string, () => Promise<unknown>][] = [
    ["a quiet channel", () => follow(c(quietChannel), inChannel(quietChannel))],
    ["the busiest channel", amongOthers],
  ];
  /** An agent at work on the channel for as long as the step's runs take: its calls and what they print. */
  let working = false;
  const keepWorking = async (channelId: string) => {
    if (working) return;
    working = true;
    const where = { channelId, threadId: null, agentId: agents[2] as string, runId: crypto.randomUUID() };
    const tell = (...events: object[]) => make({ events: events as never });
    await tell({ type: "agent.thinking", ...where }, { type: "agent.run", ...where, status: "running" });
    void (async () => {
      for (let i = 0; working; i++) {
        const code = { language: "bash", source: `bun test part-${i}` };
        await tell({ type: "agent.tool", ...where, tool: "run_code", toolUseId: `c${i}`, code });
        for (let k = 0; k < 10; k++) {
          await Bun.sleep(100);
          await tell({
            type: "agent.tool.output",
            ...where,
            toolUseId: `c${i}`,
            stream: "stdout",
            text: `line ${k}\n`,
          });
        }
        await tell({ type: "agent.tool", ...where, tool: null, toolUseId: `c${i}` });
      }
      await tell({ type: "agent.idle", ...where });
    })();
  };
  for (const [where, there] of rooms) {
    for (const answering of where === "the busiest channel" ? [false, true] : [false]) {
      const name = `${where}${answering ? ", an agent at work there" : ""}`;
      const ready = async () => {
        working = false;
        await there();
        if (answering) await keepWorking(busiest as string);
      };
      for (const [what, done] of [
        ["my message shows", (m: Awaited<ReturnType<typeof write>>) => m.row],
        ["my message is sent", (m: Awaited<ReturnType<typeof write>>) => m.kept],
      ] as const)
        await step(
          `send: ${what} in ${name}`,
          async () => {
            const message = await write();
            return felt(enter, done(message));
          },
          ready,
        );
    }
  }
  working = false;
  /** On the busiest channel with a message of mine there and the pointer away. */
  const withMine = async () => {
    await amongOthers();
    const message = await write();
    await enter();
    await until(message.kept);
    // The row gets its foot (who answers) a moment after it is sent.
    await quiet();
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 });
  };
  const fresh = async () => {
    await open(c(busiest as string), messages);
    await quiet();
    await listen();
  };
  const lastRow = `${rows}.at(-1)`;
  const reactButton = `${lastRow}.querySelector('button[aria-label="React"], button[aria-label="Reagir"]')`;
  /** The pointer over the last message, its bar there. */
  const overLast = async () => {
    const [x, y] = await run<[number, number]>(
      `(() => { const r = ${lastRow}.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`,
    );
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await until(reactButton);
    await Bun.sleep(300);
  };
  const emojiCell = "document.querySelector('.ac-emoji__cell')";
  const shut = async () => {
    await strike("Escape", "Escape", 27);
    await until(`!${emojiCell} && !document.querySelector('[role=dialog]')`);
  };
  for (const [when, first] of [
    [", first time", true],
    ["", false],
  ] as const) {
    const again = async () => {
      if (first) return fresh();
      await onBusiest();
      await listen();
    };
    await step(
      `message: open the emoji picker from the box${when}`,
      async () => {
        const ms = await felt(
          () => press("[...document.querySelectorAll('.ac-composer__emoji')].find((e) => e.checkVisibility())"),
          emojiCell,
        );
        await shut();
        return ms;
      },
      again,
    );
    await step(
      `message: open the mention list${when}`,
      async () => {
        await inBox();
        const ms = await felt(
          () => strike("@", "Digit2", 50, "@"),
          "document.querySelector('.ac-suggest [role=option]')",
        );
        await inBox();
        return ms;
      },
      again,
    );
    await step(
      `message: open the emoji picker to react${when}`,
      async () => {
        const ms = await felt(() => press(reactButton), emojiCell);
        await shut();
        return ms;
      },
      async () => {
        await again();
        await overLast();
      },
    );
  }
  await step(
    "message: a reaction shows",
    async () => {
      await run(`(() => { window.__row = ${lastRow}; })()`);
      const pills = `window.__row.querySelectorAll('.ac-react[aria-pressed="true"]').length`;
      const had = await run<number>(pills);
      return felt(() => press(`document.querySelectorAll('.ac-emoji__cell')[${had + 3}]`), `${pills} > ${had}`);
    },
    async () => {
      await withMine();
      await overLast();
      await press(reactButton);
      await until(emojiCell);
    },
  );
  const field = "document.querySelector('[role=dialog] textarea')";
  await step(
    "message: open the last one to edit",
    async () => {
      const ms = await felt(() => strike("ArrowUp", "ArrowUp", 38), field);
      await shut();
      return ms;
    },
    async () => {
      await withMine();
      await inBox();
    },
  );
  await step(
    "message: an edit shows",
    async () => {
      const text = `Edited ${++wrote}`;
      await run(`(() => { const e = ${field}; e.focus(); e.select(); })()`);
      await cdp("Input.insertText", { text });
      return felt(
        () => press("[...document.querySelectorAll('[role=dialog] .ac-dialog__foot button')].at(-1)"),
        `[...document.querySelectorAll('article[data-message-id]')].some((a) => a.textContent.includes(${JSON.stringify(text)}))`,
      );
    },
    async () => {
      await withMine();
      await inBox();
      await strike("ArrowUp", "ArrowUp", 38);
      await until(field);
    },
  );

  const results: Results = {};
  for (const [name, list] of Object.entries(raw)) {
    const of = (k: keyof Cost) => Math.round(median(list.map((r) => r[k] ?? 0)) * 10) / 10;
    results[name] = {
      ms: of("ms"),
      work: of("work"),
      script: of("script"),
      blocked: of("blocked"),
      requests: of("requests"),
      kb: of("kb"),
      components: of("components"),
    };
    if (list[0]?.tasks !== undefined)
      Object.assign(results[name], { tasks: of("tasks"), timers: of("timers"), frames: of("frames") });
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
  const quietOnes = Object.entries(results).filter(([, r]) => r.tasks !== undefined);
  if (quietOnes.length > 0) console.log("\n| Quiet step | Tasks | Timers | Frames |\n| --- | --- | --- | --- |");
  for (const [name, r] of quietOnes) {
    const w = old[name];
    console.log(
      `| ${name} | ${cell(r.tasks ?? 0, w?.tasks)} | ${cell(r.timers ?? 0, w?.timers)} | ${cell(r.frames ?? 0, w?.frames)} |`,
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
