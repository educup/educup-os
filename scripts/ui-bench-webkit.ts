/**
 * What scripts/ui-bench.ts does, in the engine the desktop app draws with: the same steps on the same seeded server in
 * WebKitGTK (scripts/ui-bench-webkit.py, the library the app uses on Linux), in Chrome and in Firefox, one after the
 * other. All are plain windows of one compositor nobody sees (`kwin_wayland --virtual`), on this computer's graphics
 * card, at its own speed: neither WebKit nor Firefox has a way to slow the CPU down.
 *
 *   bun run --cwd apps/web build
 *   bun scripts/ui-bench-webkit.ts <seeded folder> [--engine webkit,chrome,firefox] [--runs 5] [--only <text>]
 *     [--dist <dir>] [--out <json>] [--against <json>] [--desktop gpu|cpu] [--firefox <path>]
 *
 * Everything is timed from inside the page, the same way in both: how long until the screen shows what was asked
 * (`shown`: from the press to the second frame that has it), the longest wait between two frames until the page rests
 * again (`gap`), and how long the main thread kept a message waiting meanwhile (`busy`), asked every few milliseconds.
 * `--desktop` tells the page it is in the desktop app, whose window has its own styles, drawn by the graphics card or
 * by the CPU (Linux's compatibility mode, in WebKit too). Needs Linux with kwin_wayland, python3-gi and
 * gir1.2-webkit2-4.1; `--firefox` is Mozilla's own build unpacked (Ubuntu's snap sees no folder of this script's).
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { gatherStatistics } from "../apps/server/scripts/perf/statistics";
import { findChrome } from "./geometry/check";

const { values: flags, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    engine: { type: "string", default: "webkit,chrome" },
    runs: { type: "string", default: "5" },
    only: { type: "string" },
    dist: { type: "string" },
    out: { type: "string" },
    against: { type: "string" },
    desktop: { type: "string" },
    firefox: { type: "string", default: "firefox" },
  },
});
const seeded = positionals[0];
if (!seeded || !existsSync(join(seeded, "seed.json"))) {
  console.error(
    "usage: bun scripts/ui-bench-webkit.ts <seeded folder> [--engine webkit,chrome,firefox] [--runs n] [--only t]",
  );
  process.exit(2);
}
const RUNS = Number(flags.runs);
const ROOT = resolve(import.meta.dir, "..");
const WIDTH = 1440;
const HEIGHT = 900;

type Engine = "webkit" | "chrome" | "firefox";
/** A window with the site in it. `run` is the body of an async function in the page. */
interface Page {
  goto(url: string): Promise<unknown>;
  run<T>(body: string): Promise<T>;
  /** Everything kept but the sign-in. */
  forget(): Promise<unknown>;
  key(name: string, control?: boolean): Promise<unknown>;
  text(text: string): Promise<unknown>;
  press(x: number, y: number): Promise<unknown>;
  wheel(x: number, y: number, dy: number): Promise<unknown>;
  close(): Promise<void>;
}
interface Cost {
  shown: number;
  busy: number;
  gap: number;
}
type Results = Record<string, Cost>;

const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0;

const DESKTOP = flags.desktop
  ? `window.__agentesDesktop = ${JSON.stringify({ platform: "linux", renderer: flags.desktop, version: "9.9.9", seen: true })};`
  : "";
/** In the page before anything of its own: `__probe.start()`, then `__probe.stop()` once it rests. */
const PROBE = `${DESKTOP}
window.__probe = (() => {
  let on = false, asking = false, busy = 0, gap = 0, last = 0, frame = 0, held = 0;
  const { port1, port2 } = new MessageChannel();
  // A question every few ms, never one after another: asked without a pause, they alone slowed WebKit's page by a third.
  const ask = () => port2.postMessage(0);
  port1.onmessage = () => {
    const now = performance.now();
    if (now - last > 10) { busy += now - last - 6; held = now; }
    last = now;
    if (on) setTimeout(ask, 2);
    else asking = false;
  };
  const tick = () => {
    if (!on) return;
    const now = performance.now();
    if (frame) { gap = Math.max(gap, now - frame); if (now - frame > 34) held = now; }
    frame = now;
    requestAnimationFrame(tick);
  };
  const start = () => {
    on = true; busy = gap = frame = 0; last = held = performance.now();
    if (!asking) { asking = true; ask(); }
    requestAnimationFrame(tick);
  };
  // At rest: half a second with the main thread and the frames free.
  const stop = async () => {
    const from = performance.now();
    while (performance.now() - Math.max(held, from) < 500 && performance.now() - from < 8000)
      await new Promise((ok) => setTimeout(ok, 50));
    on = false;
    return { busy, gap };
  };
  const until = (done, at, limit = 30000) => new Promise((ok, fail) => {
    const look = () => {
      if (done()) return requestAnimationFrame(() => ok(performance.now() - at));
      if (performance.now() - at > limit) return fail(new Error("never: " + done));
      requestAnimationFrame(look);
    };
    look();
  });
  return { start, stop, until };
})();
// A page loaded anew is measured from its first moment.
window.__probe.start();`;

const work = mkdtempSync(join(os.tmpdir(), "ui-bench-webkit-"));
const data = join(work, "data");
const children: { kill(signal?: number): void; exited: Promise<unknown> }[] = [];

/** The compositor both engines draw in, with its own session bus and runtime folder, out of the person's sight. */
async function compositor() {
  const runtime = join(work, "run");
  mkdirSync(runtime, { mode: 0o700 });
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: join(work, "home"),
    LANG: process.env.LANG ?? "C.UTF-8",
    XDG_RUNTIME_DIR: runtime,
    WAYLAND_DISPLAY: "bench",
    GDK_BACKEND: "wayland",
    NO_AT_BRIDGE: "1",
  };
  mkdirSync(env.HOME);
  const kwin = Bun.spawn(
    [
      ...["kwin_wayland", "--virtual", "--width", "1600", "--height", "1000"],
      ...["--no-lockscreen", "--no-global-shortcuts", "--socket", "bench"],
    ],
    { env: { ...env, WAYLAND_DISPLAY: "" }, stdout: "ignore", stderr: "ignore" },
  );
  children.push(kwin);
  for (let i = 0; !existsSync(join(runtime, "bench")); i++) {
    if (kwin.exitCode !== null || i > 100) throw new Error("kwin_wayland didn't start");
    await Bun.sleep(100);
  }
  return env;
}

async function webkit(env: Record<string, string>): Promise<Page> {
  const cpu = flags.desktop === "cpu";
  // Videos decoded without the graphics card: Intel's driver ended WebKit's process now and then, as a channel with
  // videos in it left the screen (iHD_drv_video.so, under MediaPlayerPrivateGStreamer::flushCurrentBuffer).
  const own = { ...env, LIBVA_DRIVER_NAME: "none" };
  const host = Bun.spawn(["dbus-run-session", "python3", join(ROOT, "scripts/ui-bench-webkit.py")], {
    env: cpu ? { ...own, WEBKIT_DISABLE_DMABUF_RENDERER: "1", BENCH_GPU: "0" } : own,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  children.push(host);
  let id = 0;
  const waiting = new Map<number, { ok: (v: never) => void; fail: (e: Error) => void }>();
  void (async () => {
    let rest = "";
    const decoder = new TextDecoder();
    for await (const chunk of host.stdout) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("{")) continue;
        const said = JSON.parse(line) as { id: number; value?: never; error?: string };
        const call = waiting.get(said.id);
        waiting.delete(said.id);
        if (said.error) call?.fail(new Error(said.error));
        else call?.ok(said.value as never);
      }
    }
    for (const call of waiting.values()) call.fail(new Error("WebKit's window closed"));
  })();
  const ask = <T>(what: string, more: object = {}) =>
    new Promise<T>((ok, fail) => {
      id += 1;
      waiting.set(id, { ok: ok as (v: never) => void, fail });
      host.stdin.write(`${JSON.stringify({ id, do: what, ...more })}\n`);
      host.stdin.flush();
    });
  await ask("start", { source: PROBE });
  return {
    goto: (url) => ask("goto", { url }),
    run: (body) => ask("run", { body }),
    forget: () => ask("forget"),
    key: (key, control = false) => ask("key", { key, control }),
    text: (text) => ask("text", { text }),
    press: (x, y) => ask("move", { x, y }).then(() => ask("press", { x, y })),
    wheel: (x, y, dy) => ask("wheel", { x, y, dy }),
    close: async () => {
      host.stdin.end();
      await host.exited;
    },
  };
}

async function chrome(env: Record<string, string>): Promise<Page> {
  const child = Bun.spawn(
    [
      findChrome(),
      "--ozone-platform=wayland",
      "--remote-debugging-port=0",
      `--user-data-dir=${join(work, "chrome")}`,
      ...["--no-first-run", "--no-default-browser-check", "--no-sandbox", "--password-store=basic"],
      ...[`--app=about:blank`, `--window-size=${WIDTH},${HEIGHT}`],
    ],
    { env, stdout: "ignore", stderr: "pipe" },
  );
  children.push(child);
  const reader = child.stderr.getReader();
  const decoder = new TextDecoder();
  let log = "";
  let address: string | undefined;
  while (!address) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`Chrome didn't start: ${log.slice(-400)}`);
    log += decoder.decode(value);
    address = /ws:\/\/\S+/.exec(log)?.[0];
  }
  void (async () => {
    while (!(await reader.read()).done);
  })();
  const socket = new WebSocket(address);
  await new Promise((ok, fail) => {
    socket.onopen = ok;
    socket.onerror = fail;
  });
  let id = 0;
  const waiting = new Map<number, { ok: (v: never) => void; fail: (e: Error) => void }>();
  socket.onmessage = (e) => {
    const said = JSON.parse(String(e.data));
    const call = waiting.get(said.id);
    waiting.delete(said.id);
    if (said.error) call?.fail(new Error(said.error.message));
    else call?.ok(said.result as never);
  };
  let sessionId: string | undefined;
  const send = <T = object>(method: string, params: object = {}) =>
    new Promise<T>((ok, fail) => {
      id += 1;
      waiting.set(id, { ok: ok as (v: never) => void, fail });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  let page: string | undefined;
  for (let i = 0; !page && i < 50; i++) {
    const { targetInfos } = await send<{ targetInfos: { type: string; targetId: string }[] }>("Target.getTargets");
    page = targetInfos.find((t) => t.type === "page")?.targetId;
    if (!page) await Bun.sleep(100);
  }
  sessionId = (await send<{ sessionId: string }>("Target.attachToTarget", { targetId: page, flatten: true })).sessionId;
  await send("Page.enable");
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await send("Emulation.setDeviceMetricsOverride", {
    width: WIDTH,
    height: HEIGHT,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: PROBE });
  const mouse = (type: string, more: object) => send("Input.dispatchMouseEvent", { type, ...more });
  const CODES: Record<string, [string, number]> = { k: ["KeyK", 75], Escape: ["Escape", 27] };
  return {
    goto: (url) => send("Page.navigate", { url }),
    run: async <T>(body: string) => {
      const r = await send<{ result: { value: T }; exceptionDetails?: { exception?: { description?: string } } }>(
        "Runtime.evaluate",
        { expression: `(async () => { ${body} })()`, awaitPromise: true, returnByValue: true },
      );
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "evaluate failed");
      return r.result.value;
    },
    forget: async () => {
      await send("Network.clearBrowserCache");
      const storageTypes = "indexeddb,local_storage,cache_storage,service_workers";
      await send("Storage.clearDataForOrigin", { origin: base, storageTypes });
    },
    key: async (key, control = false) => {
      const [code, windowsVirtualKeyCode] = CODES[key] ?? [key, 0];
      for (const type of ["keyDown", "keyUp"])
        await send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode, modifiers: control ? 2 : 0 });
    },
    text: (text) => send("Input.insertText", { text }),
    press: async (x, y) => {
      await mouse("mouseMoved", { x, y });
      await mouse("mousePressed", { x, y, button: "left", clickCount: 1 });
      await mouse("mouseReleased", { x, y, button: "left", clickCount: 1 });
    },
    wheel: (x, y, dy) => mouse("mouseWheel", { x, y, deltaX: 0, deltaY: dy }),
    close: async () => {
      child.kill();
      await child.exited;
    },
  };
}

/** Firefox, through WebDriver BiDi. */
async function firefox(env: Record<string, string>): Promise<Page> {
  const profile = join(work, "firefox");
  mkdirSync(profile);
  writeFileSync(
    join(profile, "user.js"),
    [
      // Nothing of its own on the page or on the network meanwhile.
      ["browser.shell.checkDefaultBrowser", false],
      ["browser.aboutwelcome.enabled", false],
      ["datareporting.policy.dataSubmissionEnabled", false],
      ["toolkit.telemetry.enabled", false],
      ["app.normandy.enabled", false],
      ["app.update.disabledForTesting", true],
      ["browser.safebrowsing.malware.enabled", false],
      ["browser.safebrowsing.phishing.enabled", false],
      ["browser.newtabpage.enabled", false],
      ["browser.startup.page", 0],
      ["browser.tabs.warnOnClose", false],
      // Its viewer for JSON is a page of its own, which reaches no server: the bench signs in from an answer's page.
      ["devtools.jsonview.enabled", false],
    ]
      .map(([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});`)
      .join("\n"),
  );
  const child = Bun.spawn(
    [
      flags.firefox as string,
      ...["--no-remote", "--profile", profile, "--remote-debugging-port", "0"],
      // On a page from the start, or its address bar keeps the focus and the page hears of none.
      ...["--width", `${WIDTH}`, "--height", `${HEIGHT}`, `${base}/api/health`],
    ],
    { env: { ...env, MOZ_ENABLE_WAYLAND: "1", MOZ_CRASHREPORTER_DISABLE: "1" }, stdout: "ignore", stderr: "pipe" },
  );
  children.push(child);
  const reader = child.stderr.getReader();
  const decoder = new TextDecoder();
  let log = "";
  let address: string | undefined;
  while (!address) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`Firefox didn't start: ${log.slice(-400)}`);
    log += decoder.decode(value);
    address = /WebDriver BiDi listening on (ws:\/\/\S+)/.exec(log)?.[1];
  }
  void (async () => {
    while (!(await reader.read()).done);
  })();
  const socket = new WebSocket(`${address}/session`);
  await new Promise((ok, fail) => {
    socket.onopen = ok;
    socket.onerror = fail;
  });
  let id = 0;
  const waiting = new Map<number, { ok: (v: never) => void; fail: (e: Error) => void }>();
  socket.onmessage = (e) => {
    const said = JSON.parse(String(e.data));
    const call = waiting.get(said.id);
    waiting.delete(said.id);
    if (said.type === "error") call?.fail(new Error(`${said.error}: ${said.message}`));
    else call?.ok(said.result as never);
  };
  const send = <T = object>(method: string, params: object = {}) =>
    new Promise<T>((ok, fail) => {
      id += 1;
      waiting.set(id, { ok: ok as (v: never) => void, fail });
      socket.send(JSON.stringify({ id, method, params }));
    });
  await send("session.new", { capabilities: {} });
  const { contexts } = await send<{ contexts: { context: string }[] }>("browsingContext.getTree");
  const context = contexts[0]?.context as string;
  await send("browsingContext.activate", { context });
  await send("browsingContext.setViewport", { context, viewport: { width: WIDTH, height: HEIGHT } });
  await send("script.addPreloadScript", { functionDeclaration: `() => { ${PROBE} }` });
  const run = async <T>(body: string) => {
    const r = await send<{
      type: string;
      result?: { value?: string };
      exceptionDetails?: { text: string };
    }>("script.evaluate", {
      expression: `(async () => JSON.stringify({ value: (await (async () => { ${body} })()) ?? null }))()`,
      target: { context },
      awaitPromise: true,
    });
    if (r.type === "exception") throw new Error(r.exceptionDetails?.text ?? "evaluate failed");
    return JSON.parse(r.result?.value ?? "{}").value as T;
  };
  const act = (type: string, actions: object[], more: object = {}) =>
    send("input.performActions", { context, actions: [{ type, id: type, actions, ...more }] });
  const KEYS: Record<string, string> = { Escape: "\uE00C", Tab: "\uE004", Enter: "\uE007" };
  const CONTROL = "\uE009";
  const typed = (value: string) => [
    { type: "keyDown", value },
    { type: "keyUp", value },
  ];
  return {
    goto: async (url) => {
      await send("browsingContext.navigate", { context, url, wait: "none" });
    },
    run,
    forget: async () => {
      // BiDi has no order to empty the cache: the next page reads around it, and the pages after keep theirs.
      await send("network.setCacheBehavior", { cacheBehavior: "bypass" });
      setTimeout(() => void send("network.setCacheBehavior", { cacheBehavior: "default" }).catch(() => {}), 4000);
      await run(`localStorage.clear(); sessionStorage.clear();
        for (const key of await caches.keys()) await caches.delete(key);
        for (const { name } of await indexedDB.databases()) indexedDB.deleteDatabase(name);
        for (const worker of await navigator.serviceWorker.getRegistrations()) await worker.unregister();`);
    },
    key: (key, control = false) => {
      const press = typed(KEYS[key] ?? key);
      const held = [{ type: "keyDown", value: CONTROL }, ...press, { type: "keyUp", value: CONTROL }];
      return act("key", control ? held : press);
    },
    text: (text) => act("key", [...text].flatMap(typed)),
    press: (x, y) =>
      act("pointer", [
        { type: "pointerMove", x: Math.round(x), y: Math.round(y) },
        { type: "pointerDown", button: 0 },
        { type: "pointerUp", button: 0 },
      ]),
    wheel: (x, y, deltaY) => act("wheel", [{ type: "scroll", x, y, deltaX: 0, deltaY }]),
    close: async () => {
      child.kill();
      await child.exited;
    },
  };
}

let base = "";
let seed: Record<string, string> = {};

async function startServer() {
  cpSync(seeded as string, data, { recursive: true });
  gatherStatistics(data);
  base = /^PUBLIC_URL=(.*)$/m.exec(readFileSync(join(data, ".env"), "utf8"))?.[1] ?? "http://127.0.0.1:4310";
  seed = JSON.parse(readFileSync(join(data, "seed.json"), "utf8"));
  const server = Bun.spawn(
    [process.execPath, "--no-env-file", join(ROOT, "apps/server/src/native.ts"), "--until-stdin-ends", "--data", data],
    {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        LOG_LEVEL: "error",
        WEB_DIR: resolve(flags.dist ?? join(ROOT, "apps/web/dist")),
      },
      stdin: "pipe",
      stdout: "ignore",
      stderr: "ignore",
    },
  );
  children.push(server);
  for (let i = 0; ; i++) {
    if (server.exitCode !== null || i > 360) throw new Error("the server didn't start");
    const ok = await fetch(`${base}/api/health`).then(
      (r) => r.ok,
      () => false,
    );
    if (ok) return;
    await Bun.sleep(500);
  }
}

/** Opens a page and waits until it is the one there: right after the order, the window still answers for the last. */
async function arrive(page: Page, path: string) {
  await page.goto(base + path);
  const there = `return location.href.startsWith(${JSON.stringify(base + path)}) && !!window.__probe`;
  for (let i = 0; i < 200; i++) {
    await Bun.sleep(30);
    // Asked of a page on its way out, it may never answer.
    const asked = page.run<boolean>(there).catch(() => false);
    if (await Promise.race([asked, Bun.sleep(500).then(() => false)])) return;
  }
  throw new Error(`${path} never came`);
}

/** Signs the window in with a one-time token, from a page of the server's own. */
async function signIn(page: Page) {
  const minted = await fetch(`${base}/api/auth/owner-key`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({
      key: readFileSync(join(data, "owner-key"), "utf8").trim(),
      name: "Ana Souza",
      email: "ana@example.com",
    }),
  });
  const { token } = (await minted.json()) as { token: string };
  await arrive(page, "/api/health");
  const status = await page.run<number>(`return (await fetch("/api/auth/sign-in/one-time-token", { method: "POST",
    headers: { "content-type": "application/json" }, body: ${JSON.stringify(JSON.stringify({ token }))} })).status`);
  if (status !== 200) throw new Error(`the sign-in was refused: ${status}`);
}

async function measure(page: Page): Promise<Results> {
  await signIn(page);
  const org = `/org/${seed.orgId}`;
  const list = await page.run<{ id: string; name: string }[]>(
    `const r = await (await fetch("/api/app/organizations/${seed.orgId}/channels")).json(); return Array.isArray(r) ? r : r.channels`,
  );
  const busiest = seed.channelId ?? seed.generalId ?? "";
  const [one, two, ...others] = list.filter((c) => c.id !== busiest);
  if (!one || !two) throw new Error("the seed has too few channels");

  const raw: Record<string, Cost[]> = {};
  const rest = () => page.run("return window.__probe ? await __probe.stop() : null").catch(() => null);
  /** One thing a person does: `act` does it and answers how long the screen took. */
  const step = async (name: string, act: () => Promise<number>, prepare?: () => Promise<unknown>) => {
    if (flags.only && !name.includes(flags.only)) return;
    for (let i = 0; i < RUNS; i++) {
      await prepare?.();
      await rest();
      await page.run("window.__probe?.start()").catch(() => undefined);
      const shown = await act();
      const { busy, gap } = await page.run<{ busy: number; gap: number }>("return await __probe.stop()");
      raw[name] = [...(raw[name] ?? []), { shown, busy, gap }];
    }
  };

  const messages =
    "[...document.querySelectorAll('article[data-message-id]')].filter((a) => a.checkVisibility()).length > 5";
  const inChannel = (id: string) => {
    const name = list.find((c) => c.id === id)?.name ?? "";
    return `[...document.querySelectorAll('.channel__header')].some((h) => h.checkVisibility() && h.innerText.includes(${JSON.stringify(name)})) && ${messages}`;
  };
  const until = (done: string, at: string) => page.run<number>(`return await __probe.until(() => ${done}, ${at})`);
  /** A page loaded from nothing, on its own clock. */
  const open = async (path: string, done: string) => {
    await arrive(page, path);
    return until(done, "0");
  };
  const follow = async (path: string, done: string) => {
    await page.run(`document.querySelector('a[href="${path}"]')?.scrollIntoView({ block: "center" })`);
    await page.run(`window.__at = performance.now(); const a = document.querySelector('a[href="${path}"]');
      if (a) a.click(); else { history.pushState({}, "", "${path}"); dispatchEvent(new PopStateEvent("popstate")); }`);
    return until(`location.pathname === "${path}" && ${done}`, "window.__at");
  };
  const c = (id: string) => `${org}/c/${id}`;
  const blank = () => arrive(page, "/api/health");

  await step(
    "open the app, nothing kept",
    () => open(c(busiest), messages),
    async () => {
      await blank();
      await page.forget();
    },
  );
  await step("open the app again", () => open(c(busiest), messages), blank);
  if (flags.only) await open(c(busiest), messages);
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
    () => follow(c(busiest), inChannel(busiest)),
    () => follow(c(one.id), inChannel(one.id)),
  );
  await follow(c(busiest), inChannel(busiest));
  await step("type 40 letters", async () => {
    const start = await page.run<number>(
      "[...document.querySelectorAll('.ac-composer textarea')].find((t) => t.checkVisibility())?.focus(); return performance.now()",
    );
    for (const letter of "the quick brown fox jumps over a lazy dog") {
      await page.text(letter);
      await page.run("await new Promise((ok) => requestAnimationFrame(ok))");
    }
    return (await page.run<number>("return performance.now()")) - start;
  });
  await step("scroll up 12 screens", async () => {
    const start = await page.run<number>("return performance.now()");
    for (let i = 0; i < 12; i++) {
      await page.wheel(800, 450, -700);
      await page.run("await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))");
    }
    return (await page.run<number>("return performance.now()")) - start;
  });
  /** The page on screen says something: a conversation kept behind it is a `main` too. */
  const main = (chars: number) =>
    `[...document.querySelectorAll('main')].some((m) => m.checkVisibility() && m.innerText.length > ${chars})`;
  const pages: [string, string, string][] = [
    ["open Home", `${org}/home`, main(80)],
    ["open Tasks", `${org}/issues`, "document.querySelectorAll('[data-card]').length > 5"],
    ["open Agents", `${org}/agents`, main(80)],
    ["open Drive", `${org}/drive`, main(80)],
    ["open Threads", `${org}/threads`, "document.querySelectorAll('.thread-row').length > 3"],
    ["open Inbox", `${org}/notifications`, main(40)],
    ["open Calendar", `${org}/calendar`, main(80)],
    ["open Settings", `${org}/settings`, main(80)],
  ];
  const back = () => follow(c(one.id), inChannel(one.id));
  for (const [name, path, done] of pages) await step(name, () => follow(path, done), back);
  await back();
  const dismiss = () => page.key("Escape").then(() => Bun.sleep(400));
  await step(
    "open the command menu",
    async () => {
      await page.run("window.__at = performance.now()");
      await page.key("k", true);
      return until("document.querySelector('[role=dialog] input')", "window.__at");
    },
    dismiss,
  );
  await dismiss();
  /** Where a part of the page is, brought into view first. */
  const middle = (selector: string) =>
    page.run<{
      x: number;
      y: number;
    }>(`const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.checkVisibility());
      e.scrollIntoView({ block: "center" }); await new Promise((ok) => requestAnimationFrame(ok));
      const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }`);
  const pressed = async (selector: string, done: string) => {
    const { x, y } = await middle(selector);
    await page.run("window.__at = performance.now()");
    await page.press(x, y);
    return until(done, "window.__at");
  };
  const NEW = '[aria-label="New channel"]';
  await step(
    "open a menu",
    () => pressed(NEW, "document.querySelector('[role=menuitem]')"),
    async () => {
      await dismiss();
      await dismiss();
    },
  );
  await step(
    "open a dialog",
    () => pressed("[role=menuitem]", "document.querySelector('.ac-dialog input')"),
    async () => {
      await dismiss();
      await dismiss();
      await pressed(NEW, "document.querySelector('[role=menuitem]')");
    },
  );
  await dismiss();
  await dismiss();
  const COLUMN = "[...document.querySelectorAll('.members-side')].some((e) => e.checkVisibility())";
  const details = () => pressed('.channel__header [aria-label*="etails"]', "true");
  await step(
    "open the right column",
    async () => {
      await details();
      return until(COLUMN, "window.__at");
    },
    async () => {
      if (await page.run<boolean>(`return ${COLUMN}`)) await details();
      await Bun.sleep(400);
    },
  );
  const results: Results = {};
  for (const [name, runs] of Object.entries(raw)) {
    const of = (k: keyof Cost) => Math.round(median(runs.map((r) => r[k])));
    results[name] = { shown: of("shown"), busy: of("busy"), gap: of("gap") };
  }
  return results;
}

async function main() {
  const engines = (flags.engine as string).split(",") as Engine[];
  const [env] = await Promise.all([compositor(), startServer()]);
  const all: Partial<Record<Engine, Results>> = {};
  for (const engine of engines) {
    const page = await { webkit, chrome, firefox }[engine](env);
    all[engine] = await measure(page);
    await page.close();
  }
  const old = flags.against
    ? (JSON.parse(readFileSync(flags.against, "utf8")) as { results: Partial<Record<Engine, Results>> }).results
    : {};
  const cell = (engine: Engine, name: string, k: keyof Cost) => {
    const now = all[engine]?.[name]?.[k];
    const was = old[engine]?.[name]?.[k];
    return now === undefined ? "–" : was === undefined ? `${now}` : `${was} → ${now}`;
  };
  const names: Record<Engine, string> = { webkit: "WebKit", chrome: "Chrome", firefox: "Firefox" };
  const columns: [keyof Cost, string][] = [
    ["shown", "shown"],
    ["gap", "longest gap"],
    ["busy", "busy"],
  ];
  const head = columns.flatMap(([, label]) => engines.map((e) => `${names[e]} ${label}`));
  console.log(`| Step, ms | ${head.join(" | ")} |\n| --- |${" --- |".repeat(head.length)}`);
  for (const name of Object.keys(all[engines[0] as Engine] ?? {}))
    console.log(`| ${name} | ${columns.flatMap(([k]) => engines.map((e) => cell(e, name, k))).join(" | ")} |`);
  console.log(`\nNo CPU slowdown, median of ${RUNS}.`);
  if (flags.out) writeFileSync(flags.out, `${JSON.stringify({ runs: RUNS, results: all }, null, 2)}\n`);
}

async function stop(code: number): Promise<never> {
  for (const child of children.reverse()) child.kill();
  await Promise.all(children.map((child) => Promise.race([child.exited, Bun.sleep(5000)])));
  // What they started in turn, WebKit's accessibility bus among it, outlives them: known by the runtime folder it has.
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name)))
    try {
      if (readFileSync(`/proc/${pid}/environ`, "utf8").includes(`XDG_RUNTIME_DIR=${join(work, "run")}`))
        process.kill(Number(pid));
    } catch {
      // Gone meanwhile, or another person's.
    }
  rmSync(work, { recursive: true, force: true });
  process.exit(code);
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void stop(1));

main().then(
  () => stop(0),
  (error) => {
    console.error(error);
    return stop(1);
  },
);
