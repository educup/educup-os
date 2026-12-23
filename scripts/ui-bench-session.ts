/**
 * The web app after hours open. A person leaves it open all day: this lives such a day in about ten minutes, in headless
 * Chrome on a busy workspace (apps/server/scripts/perf/seed.ts), and says what grew: the memory, the page, the
 * listeners, the observers, the timers, the lists kept, the copy on the device, and how long it then takes to switch
 * channel and to type, against the first minute.
 *
 *   bun run --cwd apps/web build
 *   bun scripts/ui-bench-session.ts <seeded folder> [--rounds 5] [--messages 2000] [--out <json>] [--against <json>]
 *     [--snapshots <folder>] [--dist <dir>] [--pictures <n>] [--only talk|pages|page:<name>|chats] [--day 100]
 *
 * `--pictures <n>` first writes n messages with two pictures or clips each in up to 30 channels.
 *
 * One round is an hour or so of work: 40 conversations (channels and direct messages), some of their threads, every
 * page, dialogs, menus and files, the window hidden and shown again, the connection lost and back. Meanwhile two people
 * and the workspace's agents write in several channels: real runs, on a model of ours that answers at once. What a round
 * leaves behind once everything is closed and the garbage is collected should be the same after the second as after the
 * last.
 *
 * Timers of two minutes and more run `--day` times faster (a list kept half an hour after its page closed goes in 18
 * seconds), so what the app lets go of with time goes here as it does in a day. No clock is changed.
 *
 * `--snapshots` keeps the heap after the second round and after the last, for DevTools and `ui-bench-heap.ts`: on a
 * build of `--minify false`, whose names can be read. `--only` lives a round of one thing alone, to tell which leaks.
 */

import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { openApp } from "./ui-bench-app";

const { values: flags, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    rounds: { type: "string", default: "5" },
    messages: { type: "string", default: "2000" },
    pictures: { type: "string", default: "0" },
    out: { type: "string" },
    against: { type: "string" },
    snapshots: { type: "string" },
    dist: { type: "string" },
    only: { type: "string" },
    day: { type: "string", default: "100" },
    cpu: { type: "string", default: "1" },
  },
});
const seeded = positionals[0];
if (!seeded || !existsSync(join(seeded, "seed.json"))) {
  console.error("usage: bun scripts/ui-bench-session.ts <seeded folder> [--rounds n] [--messages n] [--out f]");
  process.exit(2);
}
const ROUNDS = Number(flags.rounds);
const MESSAGES = Number(flags.messages);
const does = (what: string) => !flags.only || flags.only.split(",").some((o) => o === what || o.startsWith(`${what}:`));

interface Sample {
  round: number;
  /** After a collection: MB. */
  heap: number;
  nodes: number;
  detached: number;
  listeners: number;
  observed: number;
  observers: number;
  timers: number;
  layers: number;
  queries: number;
  unwatched: number;
  /** What the lists kept weigh as text, MB. */
  data: number;
  /** The copy on this device, MB. */
  saved: number;
  requests: number;
  switchMs: number;
  typeMs: number;
}

/**
 * In the page before the app: long timers run faster, and what is made and not undone is counted. Only counts and weak
 * references are kept here, so nothing the app let go of stays alive for being counted.
 */
const watch = (day: number) => `(() => {
  const LONG = 120000;
  const quicker = (ms) => (ms >= LONG ? ms / ${day} : ms);
  const live = new Map();
  const named = (run, ms, every) =>
    (every ? "every " : "") + Math.round((ms ?? 0) / 1000) + "s " +
    (typeof run === "function" ? run.name || String(run).replace(/\\s+/g, " ").slice(0, 70) : "?");
  const { setTimeout: later, clearTimeout: drop, setInterval: every, clearInterval: end } = window;
  window.setTimeout = (run, ms, ...args) => {
    const id = later((...a) => { live.delete(id); return typeof run === "function" ? run(...a) : undefined; }, quicker(ms ?? 0), ...args);
    live.set(id, named(run, ms));
    return id;
  };
  window.clearTimeout = (id) => { live.delete(id); drop(id); };
  window.setInterval = (run, ms, ...args) => { const id = every(run, quicker(ms ?? 0), ...args); live.set(id, named(run, ms, true)); return id; };
  window.clearInterval = (id) => { live.delete(id); end(id); };
  const observers = [];
  for (const name of ["ResizeObserver", "IntersectionObserver", "MutationObserver"]) {
    const Real = window[name];
    window[name] = class extends Real {
      constructor(...a) { super(...a); this.__on = new Set(); observers.push([name, new WeakRef(this)]); }
      observe(el, ...a) { this.__on.add(new WeakRef(el)); return super.observe(el, ...a); }
      unobserve(el) { for (const r of this.__on) if (r.deref() === el) this.__on.delete(r); return super.unobserve?.(el); }
      disconnect() { this.__on.clear(); return super.disconnect(); }
    };
  }
  const sockets = new Set();
  const Socket = window.WebSocket;
  window.WebSocket = class extends Socket {
    constructor(...a) { super(...a); sockets.add(this); this.addEventListener("close", () => sockets.delete(this)); }
  };
  let hidden = false;
  Object.defineProperty(Document.prototype, "hidden", { configurable: true, get: () => hidden });
  Object.defineProperty(Document.prototype, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
  const client = () => {
    const root = document.getElementById("root");
    const key = Object.keys(root).find((k) => k.startsWith("__reactContainer$"));
    const queue = [root[key]?.stateNode?.current ?? root[key]];
    for (let n = 0; queue.length && n < 5000; n++) {
      const f = queue.shift();
      if (!f) continue;
      const c = f.memoizedProps?.client ?? f.memoizedProps?.value;
      if (c && typeof c.getQueryCache === "function") return c;
      queue.push(f.child, f.sibling);
    }
    return null;
  };
  window.__bench = {
    client,
    hide(on) { hidden = on; document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); window.dispatchEvent(new Event(on ? "blur" : "focus")); },
    cut() { for (const s of [...sockets]) s.close(4000, "bench"); },
    async counts() {
      const held = observers.filter(([, r]) => r.deref());
      const queries = client()?.getQueryCache().getAll() ?? [];
      let data = 0;
      const byKey = {};
      for (const q of queries) {
        let size = 0;
        try { size = JSON.stringify(q.state.data)?.length ?? 0; } catch {}
        data += size;
        const k = q.queryKey.map((p) => (typeof p === "string" ? (/[0-9a-f]{8}-|bench_|^[A-Za-z0-9]{32}$/.test(p) ? "*" : p) : typeof p)).join("/");
        const e = (byKey[k] ??= { n: 0, size: 0 });
        e.n++; e.size += size;
      }
      let saved = 0;
      await new Promise((ok) => {
        const open = indexedDB.open("agentes");
        open.onerror = () => ok();
        open.onsuccess = () => {
          const names = [...open.result.objectStoreNames];
          let left = names.length;
          if (!left) { open.result.close(); ok(); }
          for (const n of names) open.result.transaction(n).objectStore(n).getAll().onsuccess = (e) => {
            for (const v of e.target.result) saved += typeof v === "string" ? v.length : 0;
            if (--left === 0) { open.result.close(); ok(); }
          };
        };
      });
      return {
        attached: (() => { let n = 0; const w = document.createTreeWalker(document, NodeFilter.SHOW_ALL); while (w.nextNode()) n++; return n; })(),
        observers: held.length,
        observed: held.reduce((n, [, r]) => n + [...(r.deref()?.__on ?? [])].filter((e) => e.deref()).length, 0),
        gone: held.reduce((n, [, r]) => n + [...(r.deref()?.__on ?? [])].filter((e) => e.deref() && !e.deref().isConnected).length, 0),
        timers: live.size,
        waiting: [...live.values()].reduce((m, n) => { m[n] = (m[n] ?? 0) + 1; return m; }, {}),
        queries: queries.length,
        unwatched: queries.filter((q) => q.getObserversCount() === 0).length,
        data, saved, byKey,
      };
    },
  };
})();`;

/** An OpenAI-shaped model that answers at once, in a few pieces, always with other words. */
let answers = 0;
function answering() {
  return Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (!pathname.endsWith("/chat/completions")) return Response.json({ data: [{ id: "bench" }] });
      const body = (await req.json()) as { stream?: boolean; tools?: { function: { name: string } }[] };
      const id = `bench-${++answers}`;
      const words = `Answer ${answers}: the build is green and **${answers % 7} checks** ran.\n\n- first point\n- second, with \`code\`\n\n`;
      const usage = { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 };
      const base = { id, created: Math.floor(Date.now() / 1000), model: "bench" };
      if (!body.stream)
        return Response.json({
          ...base,
          object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content: words }, finish_reason: "stop" }],
          usage,
        });
      const parts = [
        ...(words.match(/.{1,24}/gs) ?? []).map((content) => ({ delta: { content }, finish_reason: null })),
        { delta: {}, finish_reason: "stop" },
      ].map((c) => ({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, ...c }] }));
      const text = [...parts, { ...base, object: "chat.completion.chunk", choices: [], usage }]
        .map((p) => `data: ${JSON.stringify(p)}\n\n`)
        .join("");
      return new Response(`${text}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    },
  });
}

const app = await openApp({ seeded, dist: flags.dist, cpu: Number(flags.cpu), before: watch(Number(flags.day)) });
const { cdp, run, until, seed, person, on } = app;
const model = answering();

async function main() {
  const org = `/org/${seed.orgId}`;
  const api = (path: string) => `/api/app/organizations/${seed.orgId}${path}`;
  const owner = app.owner;

  // ── Who writes meanwhile: two people who join, and the agents on a model of ours ──
  const key = await owner(api("/credentials"), {
    provider: "custom",
    label: "bench",
    apiKey: "bench",
    endpoint: { style: "openai", baseURL: `http://127.0.0.1:${model.port}/v1`, models: [{ id: "bench" }] },
  });
  const { agents } = await owner(api("/agents"));
  const { channels } = await owner(api("/channels"));
  type Row = { id: string; name: string; handle?: string };
  const talkers = (agents as Row[]).slice(0, 6);
  if (does("talk"))
    for (const a of talkers)
      await owner(api(`/agents/${a.id}`), { model: `custom:${key.id}:bench`, credentialId: key.id }, "PATCH");
  const writers = [];
  for (const name of ["rui", "lia"]) {
    const invited = await owner(api("/invitations"), { email: `${name}@example.com`, roleIds: [] });
    const writer = person();
    await writer("/api/auth/sign-up/email", { email: `${name}@example.com`, password: "correct horse battery", name });
    await writer(`/api/app/invitations/${String(invited.url).split("/invite/")[1]}/accept`, {});
    writers.push(writer);
  }
  const open = (channels as (Row & { visibility: string })[]).filter((c) => c.visibility === "public");
  const busy = [seed.channelId, ...open.map((c) => c.id).filter((id) => id !== seed.channelId)].slice(0, 9) as string[];
  for (const writer of writers) for (const id of busy) await writer(api(`/channels/${id}/join`), {}).catch(() => {});

  let sent = 0;
  let talking = does("talk");
  /** Nobody writes while it is measured: what is on its way then would be counted as left behind. */
  let quiet = false;
  /** Spread over the whole session, a little under what one person may post. */
  const talk = async (writer: ReturnType<typeof person>, which: number) => {
    const roots: string[] = [];
    while (talking && sent < MESSAGES) {
      if (quiet) {
        await Bun.sleep(100);
        continue;
      }
      const n = ++sent;
      const channel = busy[(n * 7 + which) % (n % 3 === 0 ? 1 : busy.length)] as string;
      const agent = n % 25 === 0 ? talkers[(n / 25) % talkers.length] : undefined;
      const inThread = n % 5 === 0 ? roots[n % roots.length] : undefined;
      const words = `${agent ? `@${agent.handle ?? agent.name.toLowerCase()} ` : ""}message ${n}: ${"some words about the work ".repeat(1 + (n % 6))}`;
      const posted = await writer(api(`/channels/${inThread ? seed.channelId : channel}/messages`), {
        body: words,
        ...(inThread ? { threadId: inThread } : {}),
      }).catch(() => null);
      if (posted?.id && !inThread && channel === seed.channelId) {
        roots.push(posted.id);
        roots.splice(0, roots.length - 20);
      }
      await Bun.sleep(260);
    }
  };

  // ── What the person who left it open does ──
  const messages =
    "[...document.querySelectorAll('article[data-message-id]')].filter((a) => a.checkVisibility()).length > 0";
  const at = (path: string) => `location.pathname === ${JSON.stringify(path.split("?")[0])}`;
  let requests = 0;
  /** Asked and not answered yet: the address, and since when. */
  const waiting = new Map<string, [string, number]>();
  on("Network.requestWillBeSent", (p, s) => {
    if (s !== app.sessionId) return;
    requests += 1;
    const { requestId, request } = p as { requestId: string; request: { url: string } };
    waiting.set(requestId, [request.url, Date.now()]);
  });
  for (const done of ["Network.loadingFinished", "Network.loadingFailed"])
    on(done, (p) => waiting.delete((p as { requestId: string }).requestId));
  /** A page that never came: what is there instead. A person can't go on from there, and neither can the numbers. */
  let losses = 0;
  const lost = async (path: string, why: string) => {
    const {
      at: where,
      state,
      text,
    } = await run<{ at: string; state: string; text: string }>(
      "({ at: location.href, state: navigator.onLine + ' ' + JSON.stringify((window.__bench.client()?.getQueryCache().getAll() ?? []).filter((q) => q.state.fetchStatus !== 'idle').reduce((m, q) => { const k = q.state.fetchStatus + ' ' + q.state.status + ' ' + q.queryKey[2] + '/' + (q.queryKey[4] ?? ''); m[k] = (m[k] ?? 0) + 1; return m; }, {})), text: [...document.querySelectorAll('[role=dialog], [role=alert], main')].map((e) => e.tagName + ' ' + e.className + ': ' + e.innerText.slice(0, 200)).join(' | ').replace(/\\s+/g, ' ') })",
    );
    console.error(`  ${path} never came (${why.slice(-60)})\n    at ${where}: ${text.slice(0, 900)}`);
    console.error(`    online ${state}`);
    for (const [url, at] of [...waiting.values()].slice(0, 25))
      console.error(`    waits ${Math.round((Date.now() - at) / 1000)} s: ${url.slice(-110)}`);
    if (++losses === 1) {
      const { data } = await cdp<{ data: string }>("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(os.tmpdir(), "ui-bench-lost.png"), Buffer.from(data, "base64"));
    }
  };
  const go = async (path: string, done = "true") => {
    await run(
      `(() => { window.__at = performance.now(); const a = document.querySelector('a[href="${path}"]'); if (a) a.click(); else { history.pushState({}, "", ${JSON.stringify(path)}); dispatchEvent(new PopStateEvent("popstate")); } })()`,
    );
    return until(`${at(path)} && ${done}`, "window.__at", 20_000).catch((error) => {
      return lost(path, error.message).then(() => Number.NaN);
    });
  };
  const inChannel = (name: string) =>
    `[...document.querySelectorAll('.channel__header')].some((h) => h.checkVisibility() && h.innerText.includes(${JSON.stringify(name)})) && ${messages}`;
  const press = async (key: string, code: string, vk: number, modifiers = 0) => {
    for (const type of ["keyDown", "keyUp"])
      await cdp("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: vk, modifiers });
  };
  const dismiss = () => press("Escape", "Escape", 27);
  /** Clicks the first one seen that answers `selector`; false when none does. */
  const opened: Record<string, number> = {};
  const click = async (what: string, selector: string, nth = 0) => {
    const hit = await run<boolean>(
      `(() => { const a = [...document.querySelectorAll(${JSON.stringify(selector)})].filter((e) => e.checkVisibility())[${nth}]; a?.click(); return Boolean(a); })()`,
    );
    if (hit) opened[what] = (opened[what] ?? 0) + 1;
    return hit;
  };
  const c = (id: string) => `${org}/c/${id}`;
  const one = open.find((x) => x.name === "engineering") ?? (open[1] as Row);
  const two = open.find((x) => x.name === "design") ?? (open[2] as Row);

  // Pictures and clips in every channel, not in the busiest alone: so many messages of two in each.
  const drawn = Number(flags.pictures);
  if (drawn > 0) {
    type File = { id: string; file?: { contentType: string } };
    const files = (await owner(api(`/artifacts?channelId=${seed.channelId}&kind=file&limit=100`))) as {
      artifacts: File[];
    };
    const media = files.artifacts.filter((a) => /^(image|video)\//.test(a.file?.contentType ?? ""));
    if (media.length === 0) throw new Error("the seed has no pictures");
    let at = 0;
    for (const channel of open.slice(0, 30))
      for (let n = 0; n < drawn; n++) {
        const attachments = [media[at++ % media.length]?.id, media[at++ % media.length]?.id];
        await owner(api(`/channels/${channel.id}/messages`), { body: `pictures ${n + 1}`, attachments });
      }
    console.log(`${at} pictures and clips in ${Math.min(30, open.length)} channels`);
  }

  const { dms } = await owner(api("/dms"));
  const chats = [
    ...(channels as Row[]).map((x) => c(x.id)),
    ...(dms as { with: { type: string; id: string } }[]).map((d) => `${org}/dm/${d.with.type}/${d.with.id}`),
  ];
  const { artifacts } = await owner(api("/artifacts?kind=document&limit=5"));
  const { threads } = (await owner(api("/threads"))) as { threads: { id: string }[] };
  const { messages: latest } = (await owner(api(`/channels/${seed.channelId}/messages?limit=100`))) as {
    messages: { id: string; meta?: { artifacts?: unknown[] } }[];
  };
  const pictured = latest.filter((m) => m.meta?.artifacts?.length);
  const PAGES: [string, string][] = [
    ["home", "/home"],
    ["issues", "/issues"],
    ["agents", "/agents"],
    ["drive", "/drive"],
    ["threads", "/threads"],
    ["inbox", "/notifications"],
    ["calendar", "/calendar"],
    ["routines", "/routines"],
    ["wiki", "/wiki"],
    ["dashboards", "/dashboards"],
    ["search", "/search"],
    ["skills", "/skills"],
    ["settings", "/settings"],
    ["members", "/settings/members"],
    ["connectors", "/settings/connectors"],
    ["agent", `/agents/${(agents as Row[])[0]?.id}`],
    ["task", "/issues/7"],
    ["file", `/drive/${artifacts[0]?.id}`],
  ];

  const conversations = async (round: number) => {
    for (let i = 0; i < 40; i++) {
      const path = chats[(i + round * 13) % chats.length] as string;
      await go(path);
      await Bun.sleep(120);
      if (i % 5 === 0) {
        const thread = threads[(i / 5 + round * 8) % threads.length];
        if (thread) {
          await go(`${c(seed.channelId as string)}?thread=${thread.id}`, messages);
          if (await run<boolean>("Boolean(document.querySelector('.thread-panel'))"))
            opened.thread = (opened.thread ?? 0) + 1;
          await Bun.sleep(350);
          await dismiss();
        }
      }
      if (i % 8 === 0) {
        for (let k = 0; k < 4; k++) {
          await cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x: 800, y: 450, deltaX: 0, deltaY: -900 });
          await Bun.sleep(60);
        }
      }
    }
  };
  const pages = async () => {
    const only = flags.only
      ?.split(",")
      .find((o) => o.startsWith("page:"))
      ?.slice(5);
    for (const [name, path] of PAGES) {
      if (only && only !== name) continue;
      await go(org + path);
      await Bun.sleep(350);
      // What opens over a page: its first card or row, then a menu.
      if (name === "issues" && (await click("card", ".issue-card"))) await Bun.sleep(300);
      if (name === "drive" && (await click("file row", ".drive-card__title"))) await Bun.sleep(300);
      if (name === "calendar" && (await click("event", ".cal-chip"))) await Bun.sleep(200);
      await dismiss();
      if (await click("menu", "main button[aria-haspopup]")) await Bun.sleep(120);
      await dismiss();
      await dismiss();
    }
  };
  const extras = async () => {
    for (let i = 0; i < 3; i++) {
      // Where a picture was posted, days ago: today's talk is all words.
      await go(`${c(seed.channelId as string)}?m=${pictured[i % pictured.length]?.id}`, messages);
      await Bun.sleep(400);
      await press("k", "KeyK", 75, 2);
      await Bun.sleep(250);
      await cdp("Input.insertText", { text: "de" });
      await Bun.sleep(150);
      await dismiss();
      await dismiss();
      if (await click("picture", ".artifact-tile__open, .ac-video__open")) {
        await Bun.sleep(300);
        await dismiss();
      }
      if (await click("header", ".channel__header button[aria-haspopup], .profile-trigger", i)) await Bun.sleep(120);
      await dismiss();
    }
  };
  const away = async (ms: number) => {
    await run("window.__bench.hide(true)");
    await Bun.sleep(ms);
    await run("window.__bench.hide(false)");
    await Bun.sleep(300);
  };
  const offline = async () => {
    const net = (off: boolean) =>
      cdp("Network.emulateNetworkConditions", {
        offline: off,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
    await net(true);
    await run("window.__bench.cut()");
    await Bun.sleep(2500);
    await net(false);
    await Bun.sleep(2500);
  };
  const round = async (n: number) => {
    if (does("chats")) await conversations(n);
    if (does("pages") || does("page")) await pages();
    if (does("dialogs")) await extras();
    if (does("away")) {
      await away(1500);
      await offline();
    }
  };

  // ── What is left once it is all closed ──
  let layers = 0;
  on("LayerTree.layerTreeDidChange", (p, s) => {
    const list = (p as { layers?: unknown[] }).layers;
    if (s === app.sessionId && list) layers = list.length;
  });
  let chunks: ((chunk: string) => void) | null = null;
  on("HeapProfiler.addHeapSnapshotChunk", (p, s) => {
    if (s === app.sessionId) chunks?.((p as { chunk: string }).chunk);
  });
  const samples: Sample[] = [];
  const clocks: Record<string, number>[] = [];
  const kinds: Record<string, { n: number; size: number }>[] = [];
  const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0;
  const measure = async (n: number) => {
    quiet = true;
    await answered();
    // The same two conversations and nothing else on screen, whatever the round did.
    const switches: number[] = [];
    await go(c(two.id), inChannel(two.name));
    for (let i = 0; i < 9; i++) {
      const to = i % 2 ? two : one;
      const ms = await go(c(to.id), inChannel(to.name));
      if (i > 1) switches.push(ms);
      await Bun.sleep(150);
    }
    await run(
      `[...document.querySelectorAll('[contenteditable="true"], .composer textarea')].find((e) => e.checkVisibility())?.focus()`,
    );
    const letters: number[] = [];
    for (const letter of "the quick brown fox jumps over") {
      const from = await run<number>("performance.now()");
      await cdp("Input.insertText", { text: letter });
      letters.push(
        (await run<number>(
          "new Promise((ok) => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => ok(performance.now()); c.port2.postMessage(0); }))",
        )) - from,
      );
    }
    await press("a", "KeyA", 65, 2);
    await press("Backspace", "Backspace", 8);
    // Longer than a list left half an hour ago is kept, at this day's pace.
    await Bun.sleep(Math.max(3_000, (31 * 60_000) / Number(flags.day)));
    for (let i = 0; i < 3; i++) {
      await cdp("HeapProfiler.collectGarbage");
      await Bun.sleep(300);
    }
    layers = 0;
    await cdp("LayerTree.enable");
    await run(
      "new Promise((ok) => { document.body.style.outline = '1px solid transparent'; requestAnimationFrame(() => requestAnimationFrame(() => { document.body.style.outline = ''; ok(1); })); })",
    );
    await Bun.sleep(400);
    await cdp("LayerTree.disable");
    const dom = await cdp<{ nodes: number; jsEventListeners: number }>("Memory.getDOMCounters");
    const { usedSize } = await cdp<{ usedSize: number }>("Runtime.getHeapUsage");
    type Counts = Record<
      "attached" | "observers" | "observed" | "gone" | "timers" | "queries" | "unwatched" | "data" | "saved",
      number
    >;
    const {
      byKey,
      waiting: clock,
      ...in_
    } = await run<Counts & { byKey: (typeof kinds)[number]; waiting: Record<string, number> }>(
      "window.__bench.counts()",
    );
    kinds.push(byKey);
    clocks.push(clock);
    const mb = (x: number) => Math.round((x / 1048576) * 100) / 100;
    const sample: Sample = {
      round: n,
      heap: mb(usedSize),
      nodes: dom.nodes,
      detached: dom.nodes - in_.attached,
      listeners: dom.jsEventListeners,
      observers: in_.observers,
      observed: in_.gone,
      timers: in_.timers,
      layers,
      queries: in_.queries,
      unwatched: in_.unwatched,
      data: mb(in_.data),
      saved: mb(in_.saved),
      requests,
      switchMs: Math.round(median(switches) * 10) / 10,
      typeMs: Math.round(median(letters) * 10) / 10,
    };
    samples.push(sample);
    console.log(`round ${n}, ${sent} messages, ${answers} model calls: ${JSON.stringify(sample)}`);
    if (flags.snapshots && (n === Math.min(2, ROUNDS) || n === ROUNDS)) await snapshot(`round-${n}`);
    quiet = false;
  };
  /** The agents have answered all they were asked: no new call to the model for three seconds. */
  const answered = async () => {
    for (let last = answers, still = 0, i = 0; still < 6 && i < 180; i++) {
      await Bun.sleep(500);
      still = answers === last ? still + 1 : 0;
      last = answers;
    }
  };
  const snapshot = async (name: string) => {
    mkdirSync(flags.snapshots as string, { recursive: true });
    const file = createWriteStream(join(flags.snapshots as string, `${name}.heapsnapshot`));
    chunks = (chunk) => file.write(chunk);
    await cdp("HeapProfiler.takeHeapSnapshot", { reportProgress: false, captureNumericValue: false });
    chunks = null;
    await new Promise<void>((ok) => file.end(() => ok()));
  };

  await app.open(c(seed.channelId as string), messages);
  await Bun.sleep(3_000);
  // The first minute: every kind of page seen once, so its code and its first lists aren't taken for growth.
  await go(c(one.id), inChannel(one.name));
  await measure(0);
  const talks = Promise.all(writers.map((w, i) => talk(w, i)));
  for (let n = 1; n <= ROUNDS; n++) {
    const began = Date.now();
    await round(n);
    // Its share of the messages has come before it is measured.
    while (talking && sent < Math.min(MESSAGES, (MESSAGES * n) / ROUNDS) && Date.now() - began < 180_000)
      await Bun.sleep(500);
    await measure(n);
  }
  talking = false;
  await talks;

  console.log(`opened: ${JSON.stringify(opened)}`);
  const old = flags.against
    ? (JSON.parse(readFileSync(flags.against, "utf8")) as { samples: Sample[] }).samples
    : undefined;
  const columns: [keyof Sample, string][] = [
    ["heap", "Heap, MB"],
    ["nodes", "Nodes"],
    ["detached", "Off the page"],
    ["listeners", "Listeners"],
    ["observers", "Observers"],
    ["observed", "Watching what is gone"],
    ["timers", "Timers"],
    ["layers", "Layers"],
    ["queries", "Lists"],
    ["data", "Lists, MB"],
    ["saved", "On the device, MB"],
    ["requests", "Requests"],
    ["switchMs", "Switch, ms"],
    ["typeMs", "A letter, ms"],
  ];
  console.log(`\n| Round | ${columns.map(([, t]) => t).join(" | ")} |\n|${" --- |".repeat(columns.length + 1)}`);
  for (const [i, s] of samples.entries())
    console.log(
      `| ${s.round} | ${columns.map(([k]) => (old?.[i] ? `${old[i]?.[k]} → ${s[k]}` : `${s[k]}`)).join(" | ")} |`,
    );
  const [first, last] = [kinds[Math.min(1, kinds.length - 1)] ?? {}, kinds.at(-1) ?? {}];
  const grew = Object.entries(last)
    .map(([k, v]) => ({ k, n: v.n - (first[k]?.n ?? 0), size: v.size - (first[k]?.size ?? 0), now: v }))
    .filter((g) => g.size > 20_000 || g.n > 5)
    .sort((a, b) => b.size - a.size)
    .slice(0, 15);
  if (grew.length) console.log("\nLists that grew since the first round:");
  for (const g of grew)
    console.log(`  ${g.k}: ${g.now.n} (+${g.n}), ${Math.round(g.now.size / 1024)} KB (+${Math.round(g.size / 1024)})`);
  const late = Object.entries(clocks.at(-1) ?? {})
    .map(([k, n]) => ({ k, n, more: n - (clocks[Math.min(1, clocks.length - 1)]?.[k] ?? 0) }))
    .filter((t) => t.more > 2)
    .sort((a, b) => b.more - a.more)
    .slice(0, 12);
  if (late.length) console.log("\nTimers waiting, more than after the first round:");
  for (const t of late) console.log(`  ${t.n} (+${t.more})  ${t.k}`);
  if (flags.out)
    writeFileSync(
      resolve(flags.out),
      `${JSON.stringify({ rounds: ROUNDS, messages: sent, samples, kinds: [first, last] }, null, 2)}\n`,
    );
}

const end = (code: number) => {
  model.stop(true);
  return app.stop(code);
};
main().then(
  () => end(0),
  (error) => {
    console.error(error);
    return end(1);
  },
);
