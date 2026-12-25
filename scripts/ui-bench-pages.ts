/**
 * The pages `ui-bench.ts` never opens, measured the same way (the built app in headless Chrome, its CPU slowed, against
 * a server on a seeded folder): an agent's page and its tabs, a task, the wiki, a dashboard, three sections of the
 * settings, the app store, a document, a canvas and a presentation, a picture and a PDF, and the search. Then what
 * opens over a conversation with a click or a key: the command menu, a new agent, the app store and a task. Last, a few
 * letters typed where a list answers each one (the command menu, the @ list, the search): there `content` is the mean
 * of a letter, from its key until the next frame is drawn.
 *
 * To see what grows with a workspace, run it on the usual folder and on the large one (seed-large.ts), the same build.
 *
 *   bun apps/server/scripts/perf/seed-pages.ts <seeded folder> <folder>
 *   bun run --cwd apps/web build
 *   bun scripts/ui-bench-pages.ts <folder> [--out <json>] [--against <json>] [--runs 3] [--cpu 4] [--latency 90]
 *     [--only <regular expression>] [--log] [--profile <folder>] [--dist <dir>]
 *
 * Each round starts as a new browser, on a conversation: every page is opened once (its first visit) and, after all of
 * them, once more (its second). Each starts from the conversation, by its address as a link would. `Content` is when
 * the seed's own words, rows or shapes are on screen, not the page's frame nor its placeholders. `--log` says what each
 * visit asked the server for, and when. A page's code may have come with an earlier page's: `--only` opens it alone.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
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
    latency: { type: "string", default: "90" },
    only: { type: "string" },
    log: { type: "boolean", default: false },
    profile: { type: "string" },
    dist: { type: "string" },
  },
});
const seeded = positionals[0];
const names = seeded && existsSync(join(seeded, "seed.json")) ? readFileSync(join(seeded, "seed.json"), "utf8") : "";
if (!seeded || !names.includes("boardId")) {
  console.error(
    "usage: bun scripts/ui-bench-pages.ts <folder made by seed-pages.ts> [--out f] [--against f] [--runs n]",
  );
  process.exit(2);
}
const seed = JSON.parse(names) as Record<string, string>;
const RUNS = Number(flags.runs);
const ROOT = resolve(import.meta.dir, "..");

interface Visit {
  ms: number;
  work: number;
  requests: number;
  kb: number;
}
type Cost = { first: Visit; second: Visit };
const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0;

// ── What is opened: its address, and what says its content is there ──
/**
 * Inside the page on screen, no longer the conversation it was opened from: `words` are read, and none of its
 * placeholders is left. The words are the seed's own, so any language of the app reads the same.
 */
const page = (test: string) =>
  `(() => { const m = [...document.querySelectorAll("main")].find((e) => e.checkVisibility()); if (!m || m.querySelector("article[data-message-id]")) return false; const words = m.innerText; const waits = [...m.querySelectorAll(".ac-skeleton, .ac-skeleton-group, [aria-busy='true']")].some((e) => e.checkVisibility()); return !waits && Boolean(${test}); })()`;
const inDialog = (test: string) =>
  `[...document.querySelectorAll("[role=dialog]")].some((d) => d.checkVisibility() && Boolean(${test}))`;
const agent = `/agents/${seed.agentId}`;
const tabOpen = `words.includes("Ada") && m.querySelector('[role="tab"][aria-selected="true"]')`;
const PAGES: [name: string, path: string, content: string][] = [
  ["Agent", agent, page(tabOpen)],
  ...["instructions", "access", "skills", "memory", "files", "usage", "activity", "settings", "advanced"].map(
    (tab): [string, string, string] => [
      `Agent › ${tab}`,
      `${agent}?tab=${tab}`,
      page(tab === "memory" ? `${tabOpen} && words.includes("60")` : tabOpen),
    ],
  ),
  ["Task", "/issues/5", page(`words.includes("Steps to reproduce") && words.includes("Task 5")`)],
  ["Wiki, long page", `/wiki/${seed.wikiSlug}`, page(`words.includes("How we handle case 2")`)],
  ["Dashboard", `/dashboards/${seed.boardId}`, page(`words.includes("$248k of $400k") && words.includes("Channels")`)],
  ["Settings › Members", "/settings/members", page(`words.includes("Divya Rao") && words.includes("Olga Novak")`)],
  ["Settings › Usage", "/settings/usage", page(`words.length > 300 && m.querySelectorAll("[role=tab]").length > 1`)],
  ["Settings › Integrations", "/settings/integrations", page(`words.length > 200 && m.querySelector("[role=tab]")`)],
  [
    "App store",
    "/settings/connectors?apps=store",
    inDialog(`d.innerText.includes("GitHub") && d.querySelectorAll("button").length > 10`),
  ],
  [
    "Document",
    `/drive/${seed.documentId}`,
    page(`m.querySelector(".ProseMirror") && words.includes("How we handle case 2")`),
  ],
  ["Canvas", `/drive/${seed.canvasId}`, page(`words.includes("Idea 0") && words.includes("Step 1")`)],
  ["Presentation", `/drive/${seed.slidesId}`, page(`words.includes("what we shipped")`)],
  [
    "Picture",
    `/drive?artifact=${seed.pictureId}`,
    inDialog(`[...d.querySelectorAll("img")].some((i) => i.complete && i.naturalWidth > 200)`),
  ],
  [
    "PDF",
    `/drive?artifact=${seed.pdfId}`,
    // Its first page has words on it: something dark across the lines near its top.
    inDialog(
      `(() => { const c = d.querySelector(".mf-page__canvas"); if (!c || !c.width) return false; const row = c.getContext("2d").getImageData(0, Math.round(c.height * 0.1), c.width, 6).data; for (let i = 0; i < row.length; i += 4) if (row[i + 3] > 0 && row[i] < 128) return true; return false; })()`,
    ),
  ],
  ["Search", "/search", `document.querySelectorAll(".search-hit").length > 5`],
  ["Tasks", "/issues", page(`m.querySelectorAll(".issue-card").length > 10`)],
  ["Drive", "/drive", page(`m.querySelectorAll(".drive-card").length > 10`)],
  ["Threads", "/threads?tab=all", page(`words.length > 1200`)],
  // The usual folder's inbox is empty, and says so.
  ["Inbox", "/notifications?filter=all", page(`words.length > 100 && !m.querySelector("[role=progressbar]")`)],
];
/** Where letters are typed: how to get there, the field, and what is typed. */
const TYPED: Record<string, { open: "Ctrl+K" | string; field: string; letters: string }> = {
  "Type: command menu": { open: "Ctrl+K", field: "[role=dialog] input", letters: "luna" },
  "Type: @ list": { open: "", field: ".composer textarea, textarea", letters: "@luna" },
  "Type: search": { open: "/search", field: "main input", letters: "deploy" },
};
/**
 * What opens over the conversation: pressed as a person does (the pointer gets there first, so what a hover asks for
 * is asked for), and timed from the click or the key itself until `content` is drawn.
 */
const OVER: Record<string, { press: string | "Ctrl+K"; from?: string }> = {
  "Over: command menu": { press: "Ctrl+K" },
  "Over: new agent": { press: "button.sidebar__new-agent" },
  "Over: app store": { press: 'nav a[href*="apps=store"]' },
  "Over: task": { press: 'article[data-message-id] a[href$="/issues/5"]', from: `/c/${seed.taskChannelId}` },
};
PAGES.push(
  ["Over: command menu", "", inDialog(`d.querySelector("input") && d.querySelectorAll("[role=option]").length > 5`)],
  ["Over: new agent", "", inDialog(`d.innerText.length > 80`)],
  ["Over: app store", "", inDialog(`d.innerText.includes("GitHub") && d.querySelectorAll("button").length > 10`)],
  ["Over: task", "", inDialog(`d.innerText.includes("Steps to reproduce")`)],
);
for (const name of Object.keys(TYPED)) PAGES.push([name, "", ""]);
const wanted = PAGES.filter(([name]) => !flags.only || new RegExp(flags.only).test(name));

// ── The server, on a copy of the folder ──
const work = mkdtempSync(join(os.tmpdir(), "ui-bench-pages-"));
const data = join(work, "data");
cpSync(seeded, data, { recursive: true });
gatherStatistics(data);
const base = /^PUBLIC_URL=(.*)$/m.exec(readFileSync(join(data, ".env"), "utf8"))?.[1] ?? "http://127.0.0.1:4310";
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
  const post = (path: string, json: object) =>
    fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify(json),
    });
  const key = readFileSync(join(data, "owner-key"), "utf8").trim();
  const minted = await post("/api/auth/owner-key", { key, name: "Ana Souza", email: "ana@example.com" });
  const signed = await post("/api/auth/sign-in/one-time-token", {
    token: ((await minted.json()) as { token: string }).token,
  });
  const cookies = signed.headers.getSetCookie().map((c) => {
    const [pair = ""] = c.split(";");
    const at = pair.indexOf("=");
    return { name: pair.slice(0, at), value: pair.slice(at + 1), url: base };
  });
  const org = `/org/${seed.orgId}`;
  const from = `${org}/c/${seed.channelId}`;

  browser = await launch(findChrome(), join(work, "chrome"), false, false);
  const { send, on } = browser;
  const { targetId } = await send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
  const cdp = <T = Record<string, never>>(method: string, params: object = {}) => send<T>(method, params, sessionId);
  for (const domain of ["Page", "Runtime", "Network"]) await cdp(`${domain}.enable`);
  await cdp("Performance.enable", { timeDomain: "threadTicks" });
  await cdp("Network.setCookies", { cookies });
  await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp("Emulation.setCPUThrottlingRate", { rate: Number(flags.cpu) });
  if (Number(flags.latency) > 0)
    await cdp("Network.emulateNetworkConditions", {
      offline: false,
      latency: Number(flags.latency),
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
  let requests = 0;
  let bytes = 0;
  let zero = 0;
  const asked: string[] = [];
  on("Network.requestWillBeSent", (p, s) => {
    if (s !== sessionId) return;
    requests += 1;
    const url = String((p.request as { url: string }).url).replace(base, "");
    asked.push(
      `${String(Date.now() - zero).padStart(6)} ms  ${url.replace(`/api/app/organizations/${seed.orgId}`, "…").slice(0, 110)}`,
    );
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
    return (of("ScriptDuration") + of("LayoutDuration") + of("RecalcStyleDuration")) * 1000;
  };
  /**
   * `done` true: how long since `at`, on the page's clock. -1 when it never is. It looks right after each frame, when the
   * page's layout is done already: looked at in between, it would ask the page for a layout of its own each time.
   */
  const until = (done: string, at: string, limit = 20_000) =>
    run<number>(`new Promise((ok) => {
      const at = ${at};
      const c = new MessageChannel();
      const next = () => requestAnimationFrame(() => c.port2.postMessage(0));
      c.port1.onmessage = () => {
        if (${done}) return ok(performance.now() - at);
        if (performance.now() - at > ${limit}) return ok(-1);
        next();
      };
      next();
    })`);
  const quiet = async () => {
    let last = -1;
    for (let i = 0; i < 25 && last !== requests; i++) {
      last = requests;
      await Bun.sleep(350);
    }
  };
  const go = (path: string) =>
    run(
      // A new history entry with the router's own key, as a link makes: some pages open differently on one gone back to.
      `(() => { window.__at = performance.now(); const key = Math.random().toString(36).slice(2); history.pushState({ key, __TSR_key: key, __TSR_index: (history.state?.__TSR_index ?? 0) + 1 }, "", ${JSON.stringify(path)}); dispatchEvent(new PopStateEvent("popstate")); })()`,
    );
  const messages =
    "[...document.querySelectorAll('article[data-message-id]')].filter((a) => a.checkVisibility()).length > 5";
  const back = async () => {
    // A dialog over the page (the viewer, the app store) is closed first, as a person does.
    for (let i = 0; i < 3 && (await run<boolean>("Boolean(document.querySelector('[role=dialog]'))")); i++) {
      for (const type of ["keyDown", "keyUp"])
        await cdp("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await Bun.sleep(300);
    }
    await go(from);
    await until(messages, "window.__at");
    await quiet();
  };

  const raw = new Map<string, { first: Visit[]; second: Visit[] }>();
  /** Presses it as a person does, the page's clock (`window.__at`) set by the press itself. */
  const press = async (what: string) => {
    await run(
      `(() => { window.__at = Infinity; for (const type of ["click", "keydown"]) addEventListener(type, (e) => { if (e.key !== "Control") window.__at = Math.min(window.__at, e.timeStamp); }, true); })()`,
    );
    if (what === "Ctrl+K") {
      const key = { key: "k", code: "KeyK", windowsVirtualKeyCode: 75, modifiers: 2 };
      for (const type of ["rawKeyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, ...key });
      return;
    }
    const at = await run<{ x: number; y: number } | null>(
      `(() => { const el = [...document.querySelectorAll(${JSON.stringify(what)})].filter((e) => e.checkVisibility()).at(-1); if (!el) return null; el.scrollIntoView({ block: "nearest" }); const r = el.getBoundingClientRect(); return { x: r.x + Math.min(r.width / 2, 40), y: r.y + r.height / 2 }; })()`,
    );
    if (!at) throw new Error(`nothing to press: ${what}`);
    const mouse = (type: string, more = {}) => cdp("Input.dispatchMouseEvent", { type, ...at, ...more });
    await mouse("mouseMoved");
    await Bun.sleep(120);
    for (const type of ["mousePressed", "mouseReleased"]) await mouse(type, { button: "left", clickCount: 1 });
  };
  /** Types where a list answers each letter: the mean of a letter, in ms, from its key to the next frame drawn. */
  const type = async ({ open, field, letters }: (typeof TYPED)[string]) => {
    const shown = `[...document.querySelectorAll(${JSON.stringify(field)})].find((e) => e.checkVisibility())`;
    if (open === "Ctrl+K") await press(open);
    else if (open) await go(org + open);
    // The search's own field, not one of the conversation still on screen until its page comes.
    await until(open.startsWith("/") ? page('m.querySelector("input")') : shown, "performance.now()");
    await run(`${shown}.focus()`);
    await quiet();
    const each: number[] = [];
    for (const text of letters) {
      await run(
        `window.__key = new Promise((ok) => addEventListener("keydown", (e) => { const c = new MessageChannel(); c.port1.onmessage = () => ok(performance.now() - e.timeStamp); requestAnimationFrame(() => requestAnimationFrame(() => c.port2.postMessage(0))); }, { capture: true, once: true })); 0`,
      );
      await cdp("Input.dispatchKeyEvent", { type: "keyDown", text, key: text });
      await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: text });
      each.push(await run<number>("window.__key"));
      await Bun.sleep(120);
    }
    // Nothing typed is left behind (the composer keeps a draft).
    await run(`(() => { const el = ${shown}; if (el) { el.focus(); el.select(); } })()`);
    await cdp("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "Backspace",
      code: "Backspace",
      windowsVirtualKeyCode: 8,
    });
    await cdp("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Backspace",
      code: "Backspace",
      windowsVirtualKeyCode: 8,
    });
    return each.reduce((sum, ms) => sum + ms, 0) / each.length;
  };
  async function visit(name: string, path: string, content: string, which: "first" | "second", keep: boolean) {
    const start = OVER[name]?.from;
    if (start) {
      await go(org + start);
      await until(messages, "window.__at");
      await quiet();
    }
    await cdp("HeapProfiler.collectGarbage");
    if (keep) {
      await cdp("Profiler.enable");
      await cdp("Profiler.setSamplingInterval", { interval: 250 });
      await cdp("Profiler.start");
    }
    const before = { work: await spent(), requests, bytes };
    asked.length = 0;
    zero = Date.now();
    const over = OVER[name];
    const typed = TYPED[name];
    let letter = 0;
    if (typed) letter = await type(typed);
    else if (over) await press(over.press);
    else await go(org + path);
    if (name === "Search") {
      // Its own field, not one of the conversation it was opened from, which is on screen until the page's code comes.
      await until(page('m.querySelector("input")'), "window.__at");
      await run(
        "[...document.querySelectorAll('main')].find((e) => e.checkVisibility()).querySelector('input').focus()",
      );
      await cdp("Input.insertText", { text: "release" });
    }
    const ms = typed ? letter : await until(content, "window.__at");
    const seen = asked.length;
    // What it goes on doing once shown is its cost too.
    await quiet();
    const now = { work: await spent(), requests, bytes };
    if (keep) {
      const { profile } = await cdp<{ profile: object }>("Profiler.stop");
      mkdirSync(flags.profile as string, { recursive: true });
      const file = `${name}-${which}`.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
      writeFileSync(join(flags.profile as string, `${file}.cpuprofile`), JSON.stringify(profile));
    }
    if (ms < 0) {
      const has = await run<string>(
        "([...document.querySelectorAll('main, [role=dialog]')].filter((e) => e.checkVisibility()).map((e) => e.innerText).join(' ¦ ')).slice(0, 300)",
      );
      console.error(`never shown: ${name} (${which}), at ${path}: ${has.replace(/\s+/g, " ")}`);
    }
    if (flags.log)
      console.log(
        `${name}, ${which}: ${Math.round(ms)} ms\n${asked.map((a, i) => `${i < seen ? "" : "(after) "}${a}`).join("\n")}`,
      );
    const kept = raw.get(name) ?? { first: [], second: [] };
    raw.set(name, kept);
    kept[which].push({
      ms: ms < 0 ? Number.NaN : ms,
      work: now.work - before.work,
      requests: now.requests - before.requests,
      kb: (now.bytes - before.bytes) / 1024,
    });
    await back();
  }

  for (let round = 0; round < RUNS; round++) {
    await cdp("Page.navigate", { url: "about:blank" });
    await cdp("Network.clearBrowserCache");
    await cdp("Storage.clearDataForOrigin", {
      origin: base,
      storageTypes: "indexeddb,local_storage,cache_storage,service_workers",
    });
    await cdp("Page.navigate", { url: base + from });
    await Bun.sleep(50);
    await until(messages, "0", 60_000);
    // What the app does once it is up (the dialogs' code, asked for while idle) isn't the first page's cost.
    await Bun.sleep(4000);
    await quiet();
    for (const which of ["first", "second"] as const)
      for (const [name, path, content] of wanted)
        await visit(name, path, content, which, Boolean(flags.profile) && round === RUNS - 1);
  }

  const results: Record<string, Cost> = {};
  const middle = (list: Visit[]): Visit => {
    const of = (k: keyof Visit) => Math.round(median(list.map((v) => v[k])) * 10) / 10;
    return { ms: of("ms"), work: of("work"), requests: of("requests"), kb: of("kb") };
  };
  for (const [name, kept] of raw) results[name] = { first: middle(kept.first), second: middle(kept.second) };
  const old = flags.against
    ? (JSON.parse(readFileSync(flags.against, "utf8")) as { results: Record<string, Cost> }).results
    : {};
  const cell = (now: number, was: number | undefined) =>
    was === undefined ? `${Math.round(now)}` : `${Math.round(was)} → ${Math.round(now)}`;
  console.log(
    "| Page | First: content, ms | main thread, ms | requests | KB | Second: content, ms | main thread, ms | requests |\n| --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const [name, { first: a, second: b }] of Object.entries(results)) {
    const w = old[name];
    console.log(
      `| ${name} | ${cell(a.ms, w?.first.ms)} | ${cell(a.work, w?.first.work)} | ${cell(a.requests, w?.first.requests)} | ${cell(a.kb, w?.first.kb)} | ${cell(b.ms, w?.second.ms)} | ${cell(b.work, w?.second.work)} | ${cell(b.requests, w?.second.requests)} |`,
    );
  }
  console.log(`\nCPU ×${flags.cpu} slower, ${flags.latency} ms to the server, median of ${RUNS}.`);
  if (flags.out)
    writeFileSync(
      flags.out,
      `${JSON.stringify({ cpu: flags.cpu, latency: flags.latency, runs: RUNS, results }, null, 2)}\n`,
    );
}

main().then(
  () => stop(0),
  (error) => {
    console.error(error);
    return stop(1);
  },
);
