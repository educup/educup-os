/**
 * What a person waits for and downloads where the web app shows pictures and files: the built app in headless Chrome
 * against a server on a seeded folder (apps/server/scripts/perf/seed.ts), over a connection of a given delay and speed.
 *
 *   bun run --cwd apps/web build
 *   bun scripts/media-bench.ts <seeded folder> [--latency 90] [--mbit 10] [--cpu 4] [--dpr 1] [--only <regex>]
 *     [--dist <dir>] [--server <checkout>] [--out <json>] [--trace] [--shots <dir>] [--finger]
 *
 * The folder is copied first and a scene added to the copy: a conversation whose last messages hold 20 photos and 5
 * videos, one with a PDF, a photo for the person and images for six agents. Each step says: how long until the first
 * picture and until every one on screen is drawn, the bytes and requests until the page is quiet, how far the layout
 * moved (CLS), the pixels decoded for each one drawn (1 is exact; a 4,000 px photo in a 400 px box is 100), and the
 * server's processor time. `--mbit 0`: no limit. `--server`: the server of another checkout (the same app on it).
 */
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { gatherStatistics } from "../apps/server/scripts/perf/statistics";
import { findChrome, launch } from "./geometry/check";

const { values: flags, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    latency: { type: "string", default: "90" },
    mbit: { type: "string", default: "10" },
    cpu: { type: "string", default: "4" },
    dpr: { type: "string", default: "1" },
    only: { type: "string" },
    dist: { type: "string" },
    server: { type: "string" },
    out: { type: "string" },
    trace: { type: "boolean", default: false },
    shots: { type: "string" },
    finger: { type: "boolean", default: false },
  },
});
const ROOT = resolve(import.meta.dir, "..");
const [seeded, mediaFolder] = positionals;
if (!seeded || !mediaFolder || !existsSync(join(seeded, "seed.json"))) {
  console.error("usage: bun scripts/media-bench.ts <seeded folder> <media folder> [--latency ms] [--mbit n]");
  process.exit(2);
}

const work = mkdtempSync(join(os.tmpdir(), "media-bench-"));
const data = join(work, "data");
cpSync(seeded, data, { recursive: true });
gatherStatistics(data);
const base = /^PUBLIC_URL=(.*)$/m.exec(readFileSync(join(data, ".env"), "utf8"))?.[1] ?? "http://127.0.0.1:4310";
const { orgId } = JSON.parse(readFileSync(join(data, "seed.json"), "utf8")) as { orgId: string };
const server = Bun.spawn(
  [
    process.execPath,
    "--no-env-file",
    join(resolve(flags.server ?? ROOT), "apps/server/src/native.ts"),
    "--until-stdin-ends",
    "--data",
    data,
  ],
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
const began = performance.now();
/** Where the bench is, on stderr: a step that never ends is then known. */
const note = (what: string) => console.error(`${((performance.now() - began) / 1000).toFixed(1)} s: ${what}`);
let browser: Awaited<ReturnType<typeof launch>> | undefined;

/** The server's processor time so far (ms), and the most memory it held (MB). Linux only; 0 elsewhere. */
function serverUse() {
  try {
    const stat = readFileSync(`/proc/${server.pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const peak = /VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${server.pid}/status`, "utf8"))?.[1];
    return { cpu: (Number(fields[11]) + Number(fields[12])) * 10, peak: Number(peak ?? 0) / 1024 };
  } catch {
    return { cpu: 0, peak: 0 };
  }
}

interface Cost {
  first: number;
  /** Until every picture on screen is drawn, the videos aside. */
  pictures: number;
  all: number;
  kb: number;
  requests: number;
  shift: number;
  /** Pixels decoded per pixel drawn, over the pictures on screen. */
  over: number;
  server: number;
}

async function main() {
  for (
    let i = 0;
    !(await fetch(`${base}/api/health`)
      .then((r) => r.ok)
      .catch(() => false));
    i++
  ) {
    if (server.exitCode !== null || i > 240) throw new Error("the server didn't start");
    await Bun.sleep(500);
  }

  note("the server answers");

  // ── Signed in as the owner, and the scene ──
  const key = readFileSync(join(data, "owner-key"), "utf8").trim();
  const post = (path: string, body: object, cookie = "") =>
    fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base, cookie },
      body: JSON.stringify(body),
    });
  const minted = await post("/api/auth/owner-key", { key, name: "Ana Souza", email: "ana@example.com" });
  const signed = await post("/api/auth/sign-in/one-time-token", (await minted.json()) as object);
  const cookies = signed.headers.getSetCookie().map((c) => {
    const [pair = ""] = c.split(";");
    const at = pair.indexOf("=");
    return { name: pair.slice(0, at), value: pair.slice(at + 1), url: base };
  });
  const cookie = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  const api = async (method: string, path: string, body?: object | FormData) => {
    const form = body instanceof FormData;
    const res = await fetch(`${base}/api/app/organizations/${orgId}${path}`, {
      method,
      headers: { origin: base, cookie, ...(body && !form ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: form ? body : JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
  const names = readdirSync(mediaFolder as string).sort();
  const mediaFile = (name: string) => readFileSync(join(mediaFolder as string, name));
  const upload = async (channelId: string, name: string, type: string, bytes: Uint8Array) => {
    const form = new FormData();
    form.set("file", new File([bytes as Uint8Array<ArrayBuffer>], name, { type }));
    form.set("channelId", channelId);
    return (await api("POST", "/artifacts/files", form)).id as string;
  };
  const say = (channelId: string, body: string, attachments: string[]) =>
    api("POST", `/channels/${channelId}/messages`, { body, attachments });
  const photos = await api("POST", "/channels", { name: "photos", topic: "", visibility: "public" });
  const papers = await api("POST", "/channels", { name: "papers", topic: "", visibility: "public" });
  const jpgs = names.filter((n) => n.endsWith(".jpg")).slice(0, 20);
  const clips = names.filter((n) => n.endsWith(".mp4")).slice(0, 5);
  const ids: string[] = [];
  for (const n of jpgs) ids.push(await upload(photos.id, n, "image/jpeg", mediaFile(n)));
  await say(photos.id, "The first ten", ids.slice(0, 10));
  await say(photos.id, "Ten more", ids.slice(10));
  const videos: string[] = [];
  for (const n of clips) videos.push(await upload(photos.id, n, "video/mp4", mediaFile(n)));
  await say(photos.id, "And the clips", videos);
  const flat = await api("POST", "/channels", { name: "flat-papers", topic: "", visibility: "public" });
  await say(papers.id, "The report", [await upload(papers.id, "report.pdf", "application/pdf", pdf(60, 8))]);
  await say(flat.id, "The scan", [await upload(flat.id, "scan.pdf", "application/pdf", pdf(60, 60))]);
  const face = async (n: string) =>
    Buffer.from(
      await new Bun.Image(mediaFile(n)).resize(512, 512, { fit: "fill" }).jpeg({ quality: 90 }).bytes(),
    ).toString("base64");
  await api("PUT", "/me/avatar", { imageBase64: await face(jpgs[0] as string), contentType: "image/jpeg" });
  const agents = ((await api("GET", "/agents")).agents as { id: string }[]).slice(0, 6);
  for (const [i, a] of agents.entries())
    await api("PUT", `/agents/${a.id}/image`, {
      imageBase64: await face(jpgs[i + 1] as string),
      contentType: "image/jpeg",
    });

  note("the scene is made");

  // ── The browser ──
  browser = await launch(findChrome(), join(work, "chrome"), false, false);
  const { send, on } = browser;
  const { targetId } = await send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
  const cdp = <T = Record<string, never>>(method: string, params: object = {}) => send<T>(method, params, sessionId);
  for (const domain of ["Page", "Runtime", "Network", "DOM"]) await cdp(`${domain}.enable`);
  await cdp("Network.setCookies", { cookies });
  await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
  await cdp("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: Number(flags.dpr),
    mobile: false,
  });
  // A screen that is touched: no pointer over a tile tells its press ahead.
  if (flags.finger) await cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await cdp("Emulation.setCPUThrottlingRate", { rate: Number(flags.cpu) });
  const speed = Number(flags.mbit) > 0 ? (Number(flags.mbit) * 1e6) / 8 : -1;
  await cdp("Network.emulateNetworkConditions", {
    offline: false,
    latency: Number(flags.latency),
    downloadThroughput: speed,
    uploadThroughput: speed,
  });
  await cdp("Page.addScriptToEvaluateOnNewDocument", {
    source: `performance.setResourceTimingBufferSize(10000); window.__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__cls += e.value; }).observe({ type: "layout-shift", buffered: true });`,
  });
  let requests = 0;
  let bytes = 0;
  let moved = performance.now();
  const kinds = new Map<string, number>();
  const urls = new Map<string, string>();
  /** Each request of the step: its range, its status and the bytes that came (`--trace`). */
  const asked = new Map<string, { what: string; bytes: number; from: number; to: number }>();
  on("Network.requestWillBeSent", (p, s) => {
    if (s !== sessionId) return;
    requests++;
    moved = performance.now();
    const request = p.request as { url: string; headers: Record<string, string> };
    urls.set(String(p.requestId), request.url);
    const at = new URL(request.url);
    asked.set(String(p.requestId), {
      what: `${at.pathname.slice(-60)}${at.search} ${request.headers.Range ?? ""}`,
      bytes: 0,
      from: performance.now(),
      to: Number.NaN,
    });
  });
  const count = (id: unknown, n: number) => {
    bytes += n;
    const one = asked.get(String(id));
    if (one) {
      one.bytes += n;
      one.to = performance.now();
    }
    const path = new URL(urls.get(String(id)) ?? "http://x/other").pathname;
    const kind =
      /\/(thumb|file|avatars|agent-images)(\/|$)/.exec(path)?.[1] ?? (path.startsWith("/api") ? "api" : "app");
    kinds.set(kind, (kinds.get(kind) ?? 0) + n);
    moved = performance.now();
  };
  /** Bytes as they come: a video's answer never ends by itself. */
  on("Network.dataReceived", (p, s) => {
    if (s === sessionId) count(p.requestId, Number(p.encodedDataLength ?? 0));
  });
  const run = async <T>(expression: string): Promise<T> => {
    const r = await cdp<{ result: { value: T }; exceptionDetails?: { exception?: { description?: string } } }>(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
    );
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "evaluate failed");
    return r.result.value;
  };
  /** Nothing asked nor received for a second (a video's open answer, held back by the browser, counts as done). */
  const quiet = async (limit = 30_000) => {
    const from = performance.now();
    while (performance.now() - moved < 1_000 && performance.now() - from < limit) await Bun.sleep(100);
  };

  /** The pictures and videos of `scope` in the window now, and how many of them are drawn. */
  const look = (scope: string) => `(() => {
    const seen = [...document.querySelectorAll(${JSON.stringify(scope)})].filter((el) => {
      const r = el.getBoundingClientRect();
      let top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.bottom);
      for (let p = el.parentElement; p; p = p.parentElement) if (getComputedStyle(p).overflowY !== "visible") {
        const q = p.getBoundingClientRect();
        top = Math.max(top, q.top);
        bottom = Math.min(bottom, q.bottom);
      }
      return r.width > 4 && bottom - top > 2 && el.checkVisibility();
    });
    const drawn = seen.filter((el) => el.tagName === "IMG" ? el.complete && el.naturalWidth > 0
      : el.tagName === "VIDEO" ? (el.readyState >= 2 || (el.poster && performance.getEntriesByName(el.poster).length > 0)) : el.closest("[data-drawn], [data-moving]") !== null);
    let made = 0, shown = 0;
    for (const el of drawn) if (el.tagName === "IMG") {
      const r = el.getBoundingClientRect();
      made += el.naturalWidth * el.naturalHeight;
      shown += r.width * r.height * devicePixelRatio ** 2;
    }
    return { seen: seen.length, drawn: drawn.length, over: shown ? made / shown : 0,
      pictures: seen.every((el) => el.tagName !== "IMG" || drawn.includes(el)),
      missing: seen.filter((el) => !drawn.includes(el)).map((el) => el.tagName + " " + (el.readyState ?? "") + " " + (el.currentSrc || el.src).slice(-60)) };
  })()`;
  type Look = { seen: number; drawn: number; over: number; pictures: boolean; missing: string[] };

  const results: Record<string, Cost> = {};
  /**
   * One step: `act` starts it; it is done when `boxes` (or more) of `scope` are on screen and all of those are drawn.
   * `inScope`: how the scope is read again after more was scrolled in.
   */
  const step = async (
    name: string,
    scope: string,
    boxes: number,
    act: () => Promise<unknown>,
    prepare?: () => Promise<unknown>,
    limit = 20_000,
  ) => {
    if (flags.only && !new RegExp(flags.only).test(name)) return;
    await prepare?.();
    await quiet();
    kinds.clear();
    asked.clear();
    const before = { requests, bytes, server: serverUse().cpu, cls: await run<number>("window.__cls ?? 0") };
    let from = performance.now();
    // Something done for a while (a scroll): what is waited for counts from its end.
    if ((await act()) === "from its end") from = performance.now();
    let first = 0;
    let pictures = 0;
    let all = 0;
    let last: Look = { seen: 0, drawn: 0, over: 0, pictures: false, missing: [] };
    while (performance.now() - from < limit) {
      last = await run<Look>(look(scope)).catch(() => last);
      const now = performance.now() - from;
      if (!first && last.drawn > 0) first = now;
      if (!pictures && last.seen >= boxes && last.pictures) pictures = now;
      if (last.seen >= boxes && last.drawn >= last.seen) {
        all = now;
        break;
      }
      await Bun.sleep(30);
    }
    moved = performance.now();
    await quiet();
    const cls = await run<number>("window.__cls ?? 0");
    results[name] = {
      first,
      pictures: pictures || Number.NaN,
      all: all || Number.NaN,
      kb: (bytes - before.bytes) / 1024,
      requests: requests - before.requests,
      shift: cls >= before.cls ? cls - before.cls : cls,
      over: last.over,
      server: serverUse().cpu - before.server,
    };
    const parts = [...kinds].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${(n / 1024).toFixed(0)}`);
    if (flags.trace)
      for (const r of [...asked.values()].sort((a, b) => b.bytes - a.bytes).slice(0, 40))
        console.error(
          `   ${(r.bytes / 1024).toFixed(0).padStart(6)} KB  ${(r.from - from).toFixed(0).padStart(6)} to ${(r.to - from).toFixed(0).padStart(6)} ms  ${r.what}`,
        );
    note(
      `${name}: ${last.drawn} of ${last.seen} drawn; KB by kind: ${parts.join(", ")}${all ? "" : `; missing: ${last.missing.join(" | ")}`}`,
    );
  };

  const home = `${base}/org/${orgId}`;
  const goto = (url: string) => cdp("Page.navigate", { url });
  const blank = () => goto("about:blank");
  const forget = async () => {
    await blank();
    await cdp("Network.clearBrowserCache");
    await cdp("Storage.clearDataForOrigin", {
      origin: base,
      storageTypes: "indexeddb,cache_storage,service_workers",
    });
  };
  /** The app itself kept by the browser, its pictures not: what a page costs beside the app's own files. */
  const appOnly = async (path: string) => {
    await forget();
    await goto(`${home}/home`);
    await Bun.sleep(4_000);
    await quiet();
    return path;
  };
  const inApp = (path: string) =>
    run(
      `(() => { history.pushState({}, "", ${JSON.stringify(`/org/${orgId}${path}`)}); dispatchEvent(new PopStateEvent("popstate")); })()`,
    );
  const TILES = ".artifact-tile img, .artifact-tile video";

  await step(
    "conversation, first time",
    TILES,
    5,
    () => inApp(`/c/${photos.id}`),
    () => appOnly(""),
  );
  // The clips come first, at the bottom: the photos above them are drawn a moment later, and there is nothing to scroll to
  // until then.
  for (let i = 0; i < 50 && !(await run<boolean>(`!!document.querySelector(".artifact-tile__picture")`)); i++)
    await Bun.sleep(100);
  await step("its 20 photos", ".artifact-tile__picture img", 4, () =>
    run(
      `(() => { const t = [...document.querySelectorAll(".artifact-tile__picture")]; t[Math.floor(t.length / 2)]?.scrollIntoView({ block: "center" }); })()`,
    ),
  );
  /** A video's tile as it stands, for `--shots`: read from the video, then from the frame kept of it. */
  const shot = async (name: string) => {
    if (!flags.shots) return;
    await run(`document.querySelector(".ac-video--tile")?.scrollIntoView({ block: "center" })`);
    await Bun.sleep(1_500);
    const clip = await run<object | null>(
      `(() => { const r = document.querySelector(".ac-video--tile")?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, width: r.width, height: r.height, scale: 1 } : null; })()`,
    );
    if (!clip) return;
    const { data } = await cdp<{ data: string }>("Page.captureScreenshot", { format: "png", clip });
    writeFileSync(join(flags.shots, `${name}.png`), Buffer.from(data, "base64"));
  };
  await shot("read");
  // The first browser to read the videos gave their frames: from here on, everyone's.
  await step(
    "conversation, frames kept",
    TILES,
    5,
    () => inApp(`/c/${photos.id}`),
    () => appOnly(""),
  );
  await shot("kept");
  // What the page reads by itself once nothing else is loading.
  await step("the screen left alone, 8 s", TILES, 0, () => Bun.sleep(8_000));
  // Each video pressed in turn, from the press to its first moving frame: one press alone says little.
  if (!flags.only || new RegExp(flags.only).test("play")) {
    const waits: number[] = [];
    const count = await run<number>(`document.querySelectorAll(".ac-video--tile").length`);
    for (let i = 0; i < count; i++) {
      await run(`document.querySelectorAll(".ac-video--tile")[${i}].scrollIntoView({ block: "center" })`);
      // Long enough for its first bytes, where the page reads them ahead.
      await Bun.sleep(3_500);
      waits.push(
        await run<number>(`new Promise((done) => {
          const tile = document.querySelectorAll(".ac-video--tile")[${i}], v = tile.querySelector("video"), from = performance.now();
          v.muted = true;
          const moved = (_, f) => f.mediaTime > 0.02 ? (v.pause(), done(performance.now() - from)) : v.requestVideoFrameCallback(moved);
          v.requestVideoFrameCallback(moved);
          tile.querySelector(".ac-video__big").click();
          setTimeout(() => done(NaN), 8000);
        })`),
      );
    }
    note(`play pressed, to the first moving frame: ${waits.map((ms) => ms.toFixed(0)).join(", ")} ms`);
  }
  await step("conversation, again", TILES, 5, () => goto(`${home}/c/${photos.id}`), blank);
  await step(
    "Drive, first screen",
    ".drive-card .drive-pv img, .drive-card .drive-pv video",
    4,
    () => inApp("/drive"),
    () => appOnly(""),
  );
  await step("Drive, 100 files scrolled", ".drive-card .drive-pv img, .drive-card .drive-pv video", 0, async () => {
    // As a person looks for a file: a screen at a time, half a second on each.
    for (let i = 0; i < 24; i++) {
      await cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x: 800, y: 500, deltaX: 0, deltaY: 500 });
      await Bun.sleep(250);
    }
    return "from its end";
  });
  await step(
    "viewer, a photo",
    ".izoom__img",
    1,
    () =>
      run(
        `document.querySelector(".artifact-tile__picture")?.closest(".artifact-tile")?.querySelector(".artifact-tile__open")?.click()`,
      ),
    async () => {
      await appOnly("");
      await inApp(`/c/${photos.id}`);
      await Bun.sleep(3_000);
      await quiet();
      await run(`document.querySelector(".artifact-tile__picture")?.scrollIntoView({ block: "center" })`);
    },
  );
  const next = () =>
    run(
      `(() => { document.querySelector(".izoom__img")?.setAttribute("data-old", ""); document.querySelector(".artifact-nav--next")?.click(); })()`,
    );
  await step("viewer, the next one", ".izoom__img:not([data-old])", 1, next);
  await step("viewer, next at once", ".izoom__img:not([data-old])", 1, async () => {
    await next();
    await Bun.sleep(120);
    await next();
    await Bun.sleep(120);
    await next();
  });
  await step(
    "PDF, its first page",
    ".pdf-cover canvas",
    1,
    () => inApp(`/c/${papers.id}`),
    () => appOnly(""),
  );
  await step(
    "PDF, a flat page tree",
    ".pdf-cover canvas",
    1,
    () => inApp(`/c/${flat.id}`),
    () => appOnly(""),
  );
  await step(
    "faces, the agents page",
    'img[src*="/avatars/"], img[src*="/agent-images/"]',
    1,
    () => inApp("/agents"),
    () => forget().then(() => goto(`${home}/c/${papers.id}`)),
  );

  // ── A 25 MB file put in the composer ──
  if (!flags.only || new RegExp(flags.only).test("upload")) {
    const big = join(work, "big.jpg");
    const photo = mediaFile(jpgs[2] as string);
    // A picture of 25 MB: a photo, then the bytes a camera leaves after it.
    writeFileSync(
      big,
      Buffer.concat([photo, crypto.getRandomValues(new Uint8Array(65_536)), Buffer.alloc(25e6 - photo.length)]),
    );
    await goto(`${home}/c/${papers.id}`);
    await Bun.sleep(3_000);
    await quiet();
    for (let i = 0; i < 100 && !(await run(`document.querySelector('.ac-composer input[type="file"]') !== null`)); i++)
      await Bun.sleep(200);
    await quiet();
    const { root } = await cdp<{ root: { nodeId: number } }>("DOM.getDocument");
    const { nodeId } = await cdp<{ nodeId: number }>("DOM.querySelector", {
      nodeId: root.nodeId,
      selector: '.ac-composer input[type="file"]',
    });
    if (!nodeId) throw new Error("the composer's file input isn't there");
    const use = serverUse();
    const from = performance.now();
    await run(
      `window.__gap = 0; window.__beat = (() => { let last = performance.now(); const f = () => { const n = performance.now(); window.__gap = Math.max(window.__gap, n - last); last = n; requestAnimationFrame(f); }; requestAnimationFrame(f); })()`,
    );
    await cdp("DOM.setFileInputFiles", { files: [big], nodeId });
    const wait = async (done: string, limit: number) => {
      while (performance.now() - from < limit) {
        if (await run<boolean>(done)) return performance.now() - from;
        await Bun.sleep(30);
      }
      return Number.NaN;
    };
    const shown = await wait(
      `[...document.querySelectorAll('img[src^="blob:"]')].some((i) => i.complete && i.naturalWidth > 0)`,
      15_000,
    );
    const sent = await wait(`document.querySelector('.ac-composer [aria-busy="true"]') === null`, 90_000);
    console.log(
      `25 MB upload: preview ${shown.toFixed(0)} ms, sent ${sent.toFixed(0)} ms, longest frame ${(await run<number>("window.__gap")).toFixed(0)} ms, server CPU ${serverUse().cpu - use.cpu} ms, its memory ${use.peak.toFixed(0)} → ${serverUse().peak.toFixed(0)} MB at most`,
    );
  }

  const head = ["", "first ms", "pictures ms", "all ms", "KB", "requests", "shift", "px made/drawn", "server CPU ms"];
  const rows = Object.entries(results).map(([name, r]) => [
    name,
    r.first.toFixed(0),
    r.pictures.toFixed(0),
    r.all.toFixed(0),
    r.kb.toFixed(0),
    String(r.requests),
    r.shift.toFixed(3),
    r.over.toFixed(1),
    String(r.server),
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  for (const row of [head, ...rows]) console.log(row.map((c, i) => c.padEnd(widths[i] as number)).join("  "));
  if (flags.out) writeFileSync(flags.out, `${JSON.stringify(results, null, 2)}\n`);
}

/**
 * A PDF of `pages` pages, each with a picture of its own, so its first page is a small part of the file. `group`: how
 * many pages a node of its page tree holds, as a browser writes one (8), or all of them in one list, as Word does.
 */
function pdf(pages: number, group: number): Uint8Array {
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const put = (text: string | Uint8Array) => {
    const bytes = typeof text === "string" ? new TextEncoder().encode(text) : text;
    parts.push(bytes);
    length += bytes.length;
  };
  const object = (n: number, body: () => void) => {
    offsets[n] = length;
    put(`${n} 0 obj\n`);
    body();
    put("\nendobj\n");
  };
  put("%PDF-1.4\n");
  object(1, () => put("<< /Type /Catalog /Pages 2 0 R >>"));
  const groups = Math.ceil(pages / group);
  const node = (g: number) => 3 + pages * 3 + g;
  object(2, () =>
    put(
      `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: groups }, (_, g) => `${node(g)} 0 R`).join(" ")}] >>`,
    ),
  );
  for (let g = 0; g < groups; g++) {
    const kids = Array.from({ length: Math.min(group, pages - g * group) }, (_, i) => `${3 + (g * group + i) * 3} 0 R`);
    object(node(g), () => put(`<< /Type /Pages /Parent 2 0 R /Count ${kids.length} /Kids [${kids.join(" ")}] >>`));
  }
  for (let i = 0; i < pages; i++) {
    const at = 3 + i * 3;
    object(at, () =>
      put(
        `<< /Type /Page /Parent ${node(Math.floor(i / group))} 0 R /MediaBox [0 0 595 842] /Contents ${at + 1} 0 R /Resources << /XObject << /Im ${at + 2} 0 R >> >> >>`,
      ),
    );
    const draw = "q 495 0 0 742 50 50 cm /Im Do Q";
    object(at + 1, () => put(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`));
    const side = 200;
    const pixels = new Uint8Array(side * side * 3);
    for (let p = 0; p < pixels.length; p += 65_536) crypto.getRandomValues(pixels.subarray(p, p + 65_536));
    object(at + 2, () => {
      put(
        `<< /Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${pixels.length} >>\nstream\n`,
      );
      put(pixels);
      put("\nendstream");
    });
  }
  const start = length;
  const total = offsets.length;
  put(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let n = 1; n < total; n++) put(`${String(offsets[n]).padStart(10, "0")} 00000 n \n`);
  put(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
  return new Uint8Array(Buffer.concat(parts));
}

let ended = false;
async function end(code: number) {
  if (ended) return;
  ended = true;
  browser?.close(9);
  server.stdin.end();
  if (!(await Promise.race([server.exited.then(() => true), Bun.sleep(8_000)]))) server.kill(9);
  rmSync(work, { recursive: true, force: true });
  process.exit(code);
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void end(1));
await main().then(
  () => end(0),
  (error) => {
    console.error(error);
    return end(1);
  },
);
