/**
 * Two people and an agent at once, for as long as it is left running: each person has the built web app open in a
 * browser profile of their own (headless Chrome, `ui-bench-app.ts`), on the server a self-hoster runs, and both write,
 * answer in threads, react, edit and delete, with real keys and presses, around each other and around long answers that
 * arrive in pieces. One reads scrolled up at times, and at times one loses the connection, looks away or reloads.
 *
 *   bun run --cwd apps/web build
 *   bun scripts/live-soak.ts <seeded folder> [--seed 1] [--minutes 60] [--round 150] [--dist <dir>] [--out <folder>]
 *     [--only hover] [--times 300]
 *
 * The folder is `apps/server/scripts/perf/seed.ts`'s. `--seed` gives what each person does and in which order; how it
 * falls together with the rest is the machine's, so the same seed walks the same way without being the same run.
 *
 * Every `--round` seconds both stop, and once the agents are done each screen has to say what the server says, first as
 * it stands and then beside the same conversation opened anew: the messages and their order, reactions, counts of
 * replies and readers, and the unread marks of the sidebar. Whatever was written has to be on the server once. While
 * they work, no message may show twice, a person's own may not change order, and what is read above may not move by
 * itself. What breaks any of it goes to `--out`, with a picture of both screens, and the script ends with 1.
 *
 * `--only hover` asks one thing alone, `--times` over: the pointer rests where a message will come (just sent, just
 * received, just edited, and with an agent writing), and once it is there it has to have its actions.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { openApp } from "./ui-bench-app";

const { values: flags, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    seed: { type: "string", default: "1" },
    minutes: { type: "string", default: "60" },
    round: { type: "string", default: "150" },
    dist: { type: "string" },
    out: { type: "string", default: join(os.tmpdir(), "live-soak") },
    only: { type: "string" },
    times: { type: "string", default: "300" },
    cpu: { type: "string", default: "1" },
  },
});
const seeded = positionals[0];
if (!seeded || !existsSync(join(seeded, "seed.json"))) {
  console.error("usage: bun scripts/live-soak.ts <seeded folder> [--seed n] [--minutes n] [--round s] [--out folder]");
  process.exit(2);
}
const OUT = resolve(flags.out);
mkdirSync(OUT, { recursive: true });

/** The same numbers for the same seed (mulberry32). */
function dice(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    upTo: (n: number) => Math.floor(next() * n),
    of: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)] as T,
  };
}

/**
 * In each page before the app: its sockets can be cut or die without a word, its window can go behind another, and a
 * watch looks at the conversation ten times a second. Every message written here starts with who wrote it and its
 * number ("A12:"), which is how one shown twice, or before an older one, is told.
 */
const inPage = `(() => {
  // What came about reactions and lists, and when: whatever a screen shows wrong is told from it.
  const heard = [];
  const clock = () => new Date().toISOString().slice(11, 23);
  const hear = (how, text) => {
    if (how === "socket" && !/"type":"(message|agent\\.run|run)\\./.test(text)) return;
    heard.push([clock(), how, text.slice(0, 200_000)]);
    if (heard.length > 600) heard.splice(0, 100);
  };
  const ask = window.fetch;
  window.fetch = async (...a) => {
    const from = clock();
    const url = String(a[0]?.url ?? a[0]);
    const res = await ask(...a);
    if (/\\/(messages|boot)\\b/.test(url)) res.clone().text().then((text) => hear((a[1]?.method ?? "GET") + " " + url.replace(/.*organizations.[^/]*/, "").slice(0, 160) + " asked " + from, text), () => {});
    return res;
  };
  const sockets = new Set();
  const Socket = window.WebSocket;
  window.WebSocket = class extends Socket {
    constructor(...a) {
      super(...a);
      sockets.add(this);
      this.addEventListener("message", (e) => { if (this.dead) e.stopImmediatePropagation(); });
      this.addEventListener("message", (e) => { if (!this.dead && typeof e.data === "string") hear("socket", e.data); });
      this.addEventListener("open", () => heard.push([clock(), "socket opened"]));
      this.addEventListener("close", () => { sockets.delete(this); heard.push([clock(), "socket closed"]); });
    }
    send(...a) { if (!this.dead) super.send(...a); }
  };
  let hidden = false;
  Object.defineProperty(Document.prototype, "hidden", { configurable: true, get: () => hidden });
  Object.defineProperty(Document.prototype, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
  const seen = (e) => e.checkVisibility();
  const column = () => [...document.querySelectorAll(".channel__messages")].find((c) => seen(c) && !c.closest(".thread-panel"));
  const rows = () => [...(column()?.querySelectorAll("article[data-message-id]") ?? [])].filter(seen);
  const TAG = /([AR])(\\d+): /;
  const open = new Map();
  const kept = [];
  const say = (now) => {
    const at = performance.now();
    for (const what of now) if (!open.has(what)) open.set(what, at);
    for (const [what, from] of open) if (!now.has(what)) { open.delete(what); kept.push([what, Math.round(at - from)]); }
  };
  setInterval(() => {
    const now = new Set();
    const ids = new Set();
    const last = {};
    const tags = new Set();
    for (const row of rows()) {
      const id = row.dataset.messageId;
      if (ids.has(id)) now.add("twice: " + id);
      ids.add(id);
      const tag = TAG.exec(row.textContent);
      if (!tag) continue;
      if (tags.has(tag[0])) now.add("twice: " + tag[0]);
      tags.add(tag[0]);
      const n = Number(tag[2]);
      if (last[tag[1]] > n) now.add("order: " + tag[0] + " after " + tag[1] + last[tag[1]]);
      last[tag[1]] = Math.max(last[tag[1]] ?? 0, n);
    }
    say(now);
  }, 100);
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
  // Not innerText: a row out of sight isn't laid out, and has none.
  const words = (e) => (e?.textContent ?? "").replace(/\\s+/g, " ").trim();
  window.__soak = {
    rows, column, client,
    hide(on) { hidden = on; document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); window.dispatchEvent(new Event(on ? "blur" : "focus")); },
    cut() { for (const s of [...sockets]) s.close(4000, "soak"); },
    die() { for (const s of sockets) s.dead = true; },
    /** What this page was told of a message's reactions, in order. */
    told(id) {
      return heard.filter((h) => !h[2] || h[2].includes(id)).slice(-30).map(([at, how, text]) => {
        if (!text) return at + " " + how;
        // What it says of this one, up to the next message's own.
        const from = text.slice(text.indexOf(id));
        const its = from.slice(0, 6000);
        const pairs = [...its.matchAll(/"reaction":"([^"]+)","count":(\\d+)/g)].slice(0, 4).map((m) => m[1] + m[2]);
        const type = how === "socket" ? /"type":"((message|agent|run)[^"]+)"/.exec(text)?.[1] : "";
        // A list's message says the tasks it went into, and which agent has it.
        const into = [/"steeredRunIds":\\[([^\\]]*)\\]/.exec(its)?.[1], /"handled":\\[(.{0,160})/.exec(its)?.[1]].filter(Boolean).join(" handled ").replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-/g, "");
        return at + " " + how + " " + type + " read " + (/"readCount":(\\d+)/.exec(its)?.[1] ?? "-") + " reactions " + (pairs.join(" ") || "-") + (into ? " into " + into : "");
      });
    },
    /** Whether the next press falls on \`e\`, and if not, on what and how far it had moved. */
    aim(e) {
      const mine = { e, on: null, did: [] };
      window.__aim = mine;
      for (const type of ["pointerdown", "pointerup", "click"])
        addEventListener(type, (p) => { mine.did.push(type + " on " + p.target.tagName + (e?.contains(p.target) ? " of it" : " beside it") + (e?.isConnected ? "" : ", it is gone")); }, { capture: true, once: true });
      addEventListener("pointerdown", (p) => {
        mine.on = p.target;
        mine.at = { x: p.clientX, y: p.clientY };
      }, { capture: true, once: true });
    },
    did() { return (window.__aim?.did ?? []).join("; ") + (window.__aim?.e?.isConnected ? "" : "; replaced since"); },
    slip() {
      const { e, on } = window.__aim ?? {};
      if (!e || !on || e.contains(on)) return "";
      const now = e.getBoundingClientRect();
      const { x, y } = window.__aim.at;
      return "fell on " + on.tagName + " " + words(on).slice(0, 30) + ", " + (e.isConnected ? "now " + Math.round(now.x + now.width / 2 - x) + "," + Math.round(now.y + now.height / 2 - y) + " from there" : "gone meanwhile");
    },
    trouble() { const all = [...kept, ...[...open].map(([w, from]) => [w, Math.round(performance.now() - from), true])]; kept.length = 0; return all; },
    facts() {
      // A thread's line has no name of its message: it is the first one after it, before the next.
      const lines = new Map();
      let row = null;
      for (const e of column()?.querySelectorAll("article[data-message-id], .thread-line") ?? [])
        if (e.matches("article")) row = e;
        else if (row && !lines.has(row)) lines.set(row, e);
      return rows().map((row) => ({
        id: row.dataset.messageId,
        words: words(row),
        pills: [...row.querySelectorAll(".ac-react[aria-pressed]")].map((p) => words(p) + (p.getAttribute("aria-pressed") === "true" ? " mine" : "")),
        read: words(row.querySelector(".channel-read-count")),
        replies: words(lines.get(row)),
      }));
    },
    beside() {
      return [...document.querySelectorAll(".thread-panel article[data-message-id]")].filter(seen).map((r) => ({ id: r.dataset.messageId, words: words(r) }));
    },
    side() {
      return [...document.querySelectorAll(".sidebar a[data-unread]")].map((a) => [
        a.getAttribute("href"), a.dataset.unread === "true", words(a.querySelector(".sidebar__count, [class*=count]")),
      ]);
    },
    /** The middle of what of \`e\` can be seen, and whether a press there reaches it. */
    middle(e) {
      if (!e?.isConnected) return null;
      const r = e.getBoundingClientRect();
      const box = e.closest(".channel__scroll, .channel__messages")?.getBoundingClientRect();
      const top = Math.max(r.top, 0, box && box.height < innerHeight ? box.top : 0), bottom = Math.min(r.bottom, innerHeight);
      const left = Math.max(r.left, 0), right = Math.min(r.right, innerWidth);
      if (bottom - top < 2 || right - left < 2) return null;
      const x = (left + right) / 2, y = (top + bottom) / 2;
      const hit = document.elementFromPoint(x, y);
      return { x, y, there: Boolean(hit && (e.contains(hit) || hit.contains(e))) };
    },
  };
})();`;

/** What an answer is made of: some words, as many as asked, in pieces a model's pace apart. */
const WORDS =
  "the release went out this morning and the checks are green so what is left is the list of small things people asked for last week which we can take one by one starting with the ones that touch the calendar".split(
    " ",
  );
let answers = 0;
let writing = 0;
/** An OpenAI-shaped model that writes like one: a wait, then a piece every few hundredths of a second. */
function answering(roll: ReturnType<typeof dice>) {
  return Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 120,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (!pathname.endsWith("/chat/completions")) return Response.json({ data: [{ id: "soak" }] });
      const body = (await req.json()) as { stream?: boolean };
      const n = ++answers;
      const base = { id: `soak-${n}`, created: Math.floor(Date.now() / 1000), model: "soak" };
      const usage = { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 };
      if (!body.stream)
        return Response.json({
          ...base,
          object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content: `Answer ${n}.` }, finish_reason: "stop" }],
          usage,
        });
      const long = 40 + roll.upTo(360);
      const from = roll.upTo(WORDS.length);
      const text = Array.from({ length: long }, (_, i) => {
        const word = WORDS[(from + i * 7) % WORDS.length] as string;
        return i % 60 === 59 ? `${word}.\n\n` : i % 45 === 20 ? `\n- **${word}** ` : `${word} `;
      });
      const chunk = (choices: object[], more: object = {}) =>
        `data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices, ...more })}\n\n`;
      const pace = 20 + roll.upTo(60);
      const first = 200 + roll.upTo(1200);
      const stream = new ReadableStream({
        async start(out) {
          writing += 1;
          const bytes = new TextEncoder();
          try {
            await Bun.sleep(first);
            for (const content of [`Answer ${n}: `, ...text]) {
              out.enqueue(bytes.encode(chunk([{ index: 0, delta: { content }, finish_reason: null }])));
              await Bun.sleep(pace);
            }
            out.enqueue(bytes.encode(chunk([{ index: 0, delta: {}, finish_reason: "stop" }])));
            out.enqueue(bytes.encode(`${chunk([], { usage })}data: [DONE]\n\n`));
            out.close();
          } catch {
            // Stopped by whoever asked.
          } finally {
            writing -= 1;
          }
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    },
  });
}

const app = await openApp({ seeded, dist: flags.dist, cpu: Number(flags.cpu), before: inPage });
const org = `/org/${app.seed.orgId}`;
const api = (path: string) => `/api/app/organizations/${app.seed.orgId}${path}`;
const model = answering(dice(Number(flags.seed) * 31 + 7));

interface Reaction {
  reaction: string;
  count: number;
  userIds: string[];
}
interface Told {
  id: string;
  body: string;
  threadId: string | null;
  createdAt: string;
  editedAt?: string;
  deletedAt?: string;
  author: { type: string; id: string | null };
  meta?: { notice?: object };
  reactions?: Reaction[];
  replies?: { count: number };
  delivery?: { readCount: number };
}
interface Shown {
  id: string;
  words: string;
  pills: string[];
  read: string;
  replies: string;
}
type Call = ReturnType<typeof app.person>;
type Page = Omit<Awaited<ReturnType<typeof app.openAs>>, "close">;
interface Channel {
  id: string;
  name: string;
}
/** A message a person wrote: what it says now, as far as they know. */
interface Written {
  tag: string;
  channelId: string;
  thread: boolean;
  body: string;
  gone: boolean;
}

/** Something a screen can't show or do that it has to. */
const problems: { at: string; who: string; what: string }[] = [];
const began = Date.now();
const clock = () => new Date(Date.now() - began).toISOString().slice(11, 19);
let pictures = 0;
async function problem(who: Person | null, what: string) {
  problems.push({ at: clock(), who: who?.name ?? "both", what });
  console.log(`!! ${clock()} ${who?.name ?? "both"}: ${what.slice(0, 260)}`);
  if (++pictures > 40) return;
  for (const person of people) {
    const shot = await person.page
      .cdp<{ data: string }>("Page.captureScreenshot", { format: "png" })
      .catch(() => undefined);
    if (shot) writeFileSync(join(OUT, `${problems.length}-${person.name}.png`), Buffer.from(shot.data, "base64"));
  }
}

class Miss extends Error {}
/** What was pressed moved as the press came, which then fell beside it: counted, as a person's would be. */
class Slip extends Error {}
const slips: string[] = [];
const BAR = { react: "Reagir|React", more: "Mais ações da mensagem|More message actions|Mais|More" };

class Person {
  number = 0;
  written: Written[] = [];
  done: Record<string, number> = {};
  /** The connection is down: what is sent waits, what others do isn't heard. */
  offline = false;
  up = false;
  at: Channel | null = null;
  constructor(
    readonly name: string,
    readonly letter: "A" | "R",
    readonly id: string,
    readonly call: Call,
    public page: Page,
    readonly roll: ReturnType<typeof dice>,
  ) {}

  run = <T>(expression: string) => this.page.run<T>(expression);

  async key(key: string, code: string, vk: number, text?: string, modifiers = 0) {
    for (const type of ["keyDown", "keyUp"])
      await this.page.cdp("Input.dispatchKeyEvent", {
        type,
        key,
        code,
        windowsVirtualKeyCode: vk,
        modifiers,
        ...(text && type === "keyDown" ? { text } : {}),
      });
  }

  move = (x: number, y: number) => this.page.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });

  /** `find` (an expression) true within `ms`. */
  async comes(find: string, ms = 3_000): Promise<boolean> {
    for (const from = Date.now(); Date.now() - from < ms; ) {
      if (await this.run<boolean>(`Boolean(${find})`)) return true;
      await Bun.sleep(40);
    }
    return false;
  }

  /** The pointer on the middle of what `find` gives, once it stands still, and a press there. */
  async press(find: string, what: string, ms = 3_000) {
    let last = "";
    for (const from = Date.now(); Date.now() - from < ms; await Bun.sleep(60)) {
      const at = await this.run<{ x: number; y: number; there: boolean } | null>(`window.__soak.middle(${find})`);
      const stood = JSON.stringify(at) === last;
      last = JSON.stringify(at);
      if (!at?.there || !stood) continue;
      await this.move(at.x, at.y);
      await this.run(`window.__soak.aim(${find})`);
      for (const type of ["mousePressed", "mouseReleased"])
        await this.page.cdp("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 });
      const slip = await this.run<string>("window.__soak.slip()");
      if (slip) throw new Slip(`${what}: ${slip}`);
      return;
    }
    throw new Miss(what);
  }

  async go(channel: Channel, thread?: string) {
    const path = `${org}/c/${channel.id}${thread ? `?thread=${thread}` : ""}`;
    this.at = channel;
    this.up = false;
    await this.run(
      `(() => { const a = document.querySelector('.sidebar a[href="${path}"]'); if (a) a.click(); else { history.pushState({}, "", ${JSON.stringify(path)}); dispatchEvent(new PopStateEvent("popstate")); } })()`,
    );
    if (
      !(await this.comes(
        `[...document.querySelectorAll('.channel__header')].some((h) => h.checkVisibility() && h.innerText.includes(${JSON.stringify(channel.name)}))`,
        15_000,
      ))
    )
      throw new Miss(`#${channel.name} never opened`);
  }

  box = (thread = false) =>
    `[...document.querySelectorAll('${thread ? ".thread-panel" : ".channel__composer"} textarea')].find((e) => e.checkVisibility()${thread ? "" : " && !e.closest('.thread-panel')"})`;

  /** Writes and sends, as with the keyboard; what it says starts with who and which. */
  async write(words: string, thread = false): Promise<Written> {
    const box = this.box(thread);
    if (!(await this.comes(box))) throw new Miss(`no ${thread ? "thread's " : ""}box to write in`);
    const n = ++this.number;
    const tag = `${this.letter}${n}:`;
    const body = `${tag} ${words}`;
    await this.run(
      `(() => { const e = ${box}; e.focus(); e.select(); if (e.value) document.execCommand("delete"); })()`,
    );
    await this.page.cdp("Input.insertText", { text: body });
    await Bun.sleep(30 + this.roll.upTo(60));
    // A handle still being picked takes the first Enter.
    if (await this.run<boolean>("Boolean(document.querySelector('.ac-suggest [role=option]'))"))
      await this.page.cdp("Input.insertText", { text: " " });
    await this.key("Enter", "Enter", 13, "\r");
    const written = { tag, channelId: this.at?.id ?? "", thread, body, gone: false };
    if (!(await this.comes(`${box}?.value === ""`, 2_000))) throw new Miss(`${tag} stayed in the box`);
    this.written.push(written);
    note(this, `  wrote ${body.slice(0, 40)}`);
    return written;
  }

  row = (id: string) => `window.__soak.rows().find((r) => r.dataset.messageId === ${JSON.stringify(id)})`;

  /**
   * The pointer over a row, whose actions have to be there: "seen", or "bare" when it is under the pointer without
   * them for a second and a half. A row that moved as the pointer came is aimed at again, as a person does.
   */
  async reach(row: string, already = false): Promise<"seen" | "bare" | "away"> {
    let under = 0;
    for (const from = Date.now(); Date.now() - from < 4_000; await Bun.sleep(50)) {
      const now = await this.run<{ bar: boolean; under: boolean; at: { x: number; y: number; there: boolean } | null }>(
        `(() => { const r = ${row}; return { bar: Boolean(${barThere(row)}), under: Boolean(r?.matches(":hover") && r.querySelector("[role=toolbar]")), at: window.__soak.middle(r) }; })()`,
      );
      if (now.bar) return "seen";
      if (now.under) {
        under ||= Date.now();
        if (Date.now() - under > 1_500) return "bare";
        continue;
      }
      under = 0;
      if (now.at?.there && !already) await this.move(now.at.x, now.at.y);
      already = false;
    }
    return "away";
  }

  async over(id: string): Promise<boolean> {
    const row = this.row(id);
    const got = await this.reach(row);
    if (got === "bare")
      await problem(this, `no actions under the pointer on ${await this.said(id)}: ${await this.bar(row)}`);
    return got === "seen";
  }

  said = (id: string) =>
    this.run<string>(`${this.row(id)}?.innerText.replace(/\\s+/g, " ").slice(0, 60) ?? ${JSON.stringify(id)}`);
  /** How a row's bar stands: under the pointer or not, what it holds, and what the pointer is on. */
  bar = (row: string) =>
    this.run<string>(
      `(() => { const r = ${row}; if (!r) return "the row is gone"; const b = r.querySelector("[role=toolbar]"); const over = [...document.querySelectorAll(":hover")].at(-1); return JSON.stringify({ hovered: r.matches(":hover"), over: over && over.tagName + "." + over.className, bar: b && { opacity: getComputedStyle(b).opacity, events: getComputedStyle(b).pointerEvents, visibility: getComputedStyle(b).visibility, buttons: [...b.querySelectorAll("button")].map((x) => x.getAttribute("aria-label")) }, row: { ...r.dataset }, cls: r.className, above: r.closest("[data-scrolling], [data-quiet], [inert]")?.outerHTML.slice(0, 200) }); })()`,
    );

  /** Closes whatever is open over the page, and a thread a press that fell on its line opened. */
  async clear() {
    if (
      this.at &&
      (await this.run<boolean>(
        "Boolean([...document.querySelectorAll('.thread-panel')].find((p) => p.checkVisibility()))",
      ))
    )
      await this.go(this.at).catch(() => {});
    for (let i = 0; i < 4; i++) {
      if (
        !(await this.run<boolean>("Boolean(document.querySelector('[role=dialog], .ac-menu, .ac-emoji, .ac-popover'))"))
      )
        return;
      await this.key("Escape", "Escape", 27);
      await Bun.sleep(150);
    }
  }

  async net(off: boolean) {
    this.offline = off;
    await this.page.cdp("Network.emulateNetworkConditions", {
      offline: off,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
  }
}

/** A row's React button, seen: the bar shows under the pointer alone. */
const barThere = (row: string) =>
  `(() => { const b = [...(${row}?.querySelectorAll("[role=toolbar] button") ?? [])].find((b) => /^(${BAR.react})$/.test(b.getAttribute("aria-label") ?? "")); return b && b.checkVisibility({ opacityProperty: true, visibilityProperty: true }); })()`;
const button = (row: string, name: string) =>
  `[...(${row}?.querySelectorAll("[role=toolbar] button") ?? [])].findLast((b) => /^(${name})$/.test(b.getAttribute("aria-label") ?? ""))`;

/** Presses one of a message's actions; the row that moved from under the pointer meanwhile is reached again. */
async function act(who: Person, id: string, name: string, what: string) {
  for (let tries = 0; ; tries++) {
    try {
      return await who.press(button(who.row(id), name), what, 700);
    } catch (error) {
      if (error instanceof Slip) throw error;
      if (tries < 4 && (await who.over(id))) continue;
      // Its first line, where its actions are, went out of view as the conversation followed what came.
      const top = await who.run<number | null>(`${who.row(id)}?.getBoundingClientRect().top ?? null`);
      throw top === null || top < 160 || top > 800 ? new Slip(`${what}: it scrolled away`) : error;
    }
  }
}

/** A message of mine has its menu open: a list that moved under the hand can open its neighbour's instead. */
async function itsMenu(who: Person, id: string) {
  const open = `document.querySelector('[role=menu]')`;
  if (!(await who.comes(open))) throw new Slip("the message's menu: nothing opened");
  const edits = `[...document.querySelectorAll('[role=menuitem]')].some((i) => /^(Editar mensagem|Edit message)/.test(i.innerText.trim()))`;
  if (!(await who.comes(edits, 400))) throw new Slip(`the menu that opened is another message's, not ${id}'s`);
}

const people: Person[] = [];
let agents: { id: string; name: string; handle?: string }[] = [];

async function setUp() {
  const { owner } = app;
  const key = await owner(api("/credentials"), {
    provider: "custom",
    label: "soak",
    apiKey: "soak",
    endpoint: { style: "openai", baseURL: `http://127.0.0.1:${model.port}/v1`, models: [{ id: "soak" }] },
  });
  agents = (await owner(api("/agents"))).agents.slice(0, 2);
  for (const a of agents)
    await owner(api(`/agents/${a.id}`), { model: `custom:${key.id}:soak`, credentialId: key.id }, "PATCH");
  const invited = await owner(api("/invitations"), { email: "rui@example.com", roleIds: [] });
  const rui = app.person();
  await rui("/api/auth/sign-up/email", {
    email: "rui@example.com",
    password: "correct horse battery",
    name: "Rui Lima",
  });
  await rui(`/api/app/invitations/${String(invited.url).split("/invite/")[1]}/accept`, {});
  const seed = Number(flags.seed);
  const idOf = async (call: Call) => (await call("/api/app/me")).user.id as string;
  people.push(
    new Person("Ana", "A", await idOf(owner), owner, app, dice(seed * 2 + 1)),
    new Person("Rui", "R", await idOf(rui), rui, await app.openAs(rui, true), dice(seed * 2 + 2)),
  );
  for (const p of people) hear(p.page, p.name);
}

/** What a page says when something throws in it. */
const complaints = new Map<string, number>();
const sessions = new Map<string, string>();
const hear = (page: Page, name: string) => sessions.set(page.sessionId, name);
const complain = (session: string | undefined, text: string) => {
  const name = sessions.get(session ?? "");
  if (!name) return;
  const line = `${name}: ${text.replace(/\s+/g, " ").slice(0, 400)}`;
  if (!complaints.has(line)) console.log(`   ${clock()} the page of ${line}`);
  complaints.set(line, (complaints.get(line) ?? 0) + 1);
};
app.on("Runtime.exceptionThrown", (p, s) => {
  const { exceptionDetails: d } = p as {
    exceptionDetails: { text: string; exception?: { description?: string; value?: unknown } };
  };
  complain(s, d.exception?.description ?? `${d.text} ${String(d.exception?.value ?? "")}`);
});
app.on("Runtime.consoleAPICalled", (p, s) => {
  const { type, args } = p as { type: string; args: { value?: unknown; description?: string }[] };
  if (type === "error") complain(s, args.map((a) => a.description ?? String(a.value)).join(" "));
});

let channels = 0;
async function newChannel(): Promise<Channel> {
  const name = `soak-${flags.seed}-${++channels}`;
  const made = await app.owner(api("/channels"), { name });
  for (const p of people.slice(1)) await p.call(api(`/channels/${made.id}/join`), {});
  return { id: made.id, name };
}

const said = (who: Person) => {
  const list = WORDS.slice(who.roll.upTo(20));
  return list.slice(0, 2 + who.roll.upTo(who.roll.next() < 0.15 ? 60 : 12)).join(" ");
};

/** The messages on screen, newest last: only what can be acted on, their first line in view with the bar above it. */
const visible = (who: Person) =>
  who.run<{ id: string; mine: boolean; words: string }[]>(
    `window.__soak.rows().filter((r) => !r.dataset.messageId.startsWith("local-") && window.__soak.middle(r)?.there && r.getBoundingClientRect().top > 160).map((r) => ({ id: r.dataset.messageId, mine: new RegExp("${who.letter}\\\\d+: ").test(r.textContent), words: r.innerText.slice(0, 200) }))`,
  );

/** How far the conversation is scrolled from its end. */
const TO_THE_END =
  "(() => { let e = window.__soak.column(); while (e && !(e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement; return e ? e.scrollHeight - e.clientHeight - e.scrollTop : 0; })()";

/** What a person does, and how often against the rest. */
const DEEDS: Record<string, [number, (who: Person, side: Channel) => Promise<void>]> = {
  write: [18, async (who) => void (await who.write(said(who)))],
  "write two": [
    4,
    async (who) => {
      await who.write(said(who));
      await who.write(said(who));
    },
  ],
  ask: [
    5,
    async (who) => {
      if (writing > 1) return;
      const agent = who.roll.of(agents);
      await who.write(`@${agent.handle ?? agent.name.toLowerCase()} what is left of ${said(who)}?`);
    },
  ],
  react: [
    12,
    async (who) => {
      const list = await visible(who);
      const one = who.roll.of(list);
      if (!one || !(await who.over(one.id))) return;
      const row = who.row(one.id);
      await act(who, one.id, BAR.react, `the React button of ${one.words.slice(0, 20)}`);
      if (!(await who.comes("document.querySelector('.ac-emoji__cell')"))) {
        if (await who.run<boolean>(`Boolean(${row})`))
          throw new Miss(`the picker never opened: ${await who.run("window.__soak.did()")}`);
        return;
      }
      await Bun.sleep(200);
      const n = who.roll.upTo(8);
      await who.press(
        `[...document.querySelectorAll('.ac-emoji__section')].at(-8)?.querySelectorAll('.ac-emoji__cell')[${n}]`,
        "an emoji of the picker",
      );
      note(who, `  emoji ${n} on ${one.id} ${one.words.slice(0, 40)}`);
    },
  ],
  "press a pill": [
    8,
    async (who) => {
      const pills = `window.__soak.rows().flatMap((r) => [...r.querySelectorAll(".ac-react[aria-pressed]")]).filter((p) => window.__soak.middle(p)?.there)`;
      const n = await who.run<number>(`${pills}.length`);
      if (n) await who.press(`${pills}[${who.roll.upTo(n)}]`, "a pill");
    },
  ],
  edit: [
    10,
    async (who) => {
      const mine = (await visible(who)).filter((m) => m.mine);
      const one = who.roll.of(mine);
      if (!one || !(await who.over(one.id))) return;
      const tag = new RegExp(`\\b${who.letter}\\d+:`).exec(one.words)?.[0];
      const own = who.written.find((w) => w.tag === tag);
      if (!own) return;
      await act(who, one.id, BAR.more, "the message's menu");
      await itsMenu(who, one.id);
      await who.press(
        `[...document.querySelectorAll('[role=menuitem]')].find((i) => /^(Editar mensagem|Edit message)/.test(i.innerText.trim()))`,
        "Edit message in the menu",
      );
      const field = "document.querySelector('[role=dialog] textarea')";
      if (!(await who.comes(field))) throw new Miss(`the editor never opened: ${await who.run("window.__soak.did()")}`);
      const body = `${own.tag} edited ${who.roll.upTo(1000)} ${said(who)}`;
      await who.run(`(() => { const e = ${field}; e.focus(); e.select(); })()`);
      await who.page.cdp("Input.insertText", { text: body });
      await Bun.sleep(100);
      await who.press("[...document.querySelectorAll('[role=dialog] .ac-dialog__foot button')].at(-1)", "Save");
      own.body = body;
      note(who, `  edited ${one.id} ${body.slice(0, 40)}`);
    },
  ],
  delete: [
    5,
    async (who) => {
      const mine = (await visible(who)).filter((m) => m.mine);
      const one = who.roll.of(mine);
      if (!one || !(await who.over(one.id))) return;
      const tag = new RegExp(`\\b${who.letter}\\d+:`).exec(one.words)?.[0];
      const own = who.written.find((w) => w.tag === tag);
      if (!own || who.offline) return;
      await act(who, one.id, BAR.more, "the message's menu");
      await itsMenu(who, one.id);
      await who.press(
        `[...document.querySelectorAll('[role=menuitem]')].find((i) => /^(Excluir mensagem|Apagar mensagem|Delete message)/.test(i.innerText.trim()))`,
        "Delete message in the menu",
      );
      await who.press("[...document.querySelectorAll('[role=dialog] .ac-dialog__foot button')].at(-1)", "Delete");
      own.gone = true;
      note(who, `  deleted ${one.id} ${own.tag}`);
      await who.comes("!document.querySelector('[role=dialog]')", 5_000);
    },
  ],
  "answer in a thread": [
    7,
    async (who) => {
      const one = who.roll.of(await visible(who));
      if (!one || !who.at) return;
      await who.go(who.at, one.id);
      if (!(await who.comes(who.box(true), 5_000))) return;
      await who.write(said(who), true);
      if (who.roll.next() < 0.4) await who.write(said(who), true);
      await Bun.sleep(300);
      await who.go(who.at);
    },
  ],
  "read up there": [
    6,
    async (who) => {
      const at =
        "(() => { const c = window.__soak.column().getBoundingClientRect(); return [c.x + c.width / 2, 450]; })()";
      const [x, y] = await who.run<[number, number]>(at);
      for (let i = 0; i < 2 + who.roll.upTo(3); i++) {
        await who.page.cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: -500 });
        await Bun.sleep(60);
      }
      await who.move(3, 3);
      await Bun.sleep(700);
      who.up = true;
      // What is under the eye stays there, whatever comes below it.
      const mark = `(() => { const r = window.__soak.rows().find((r) => { const b = r.getBoundingClientRect(); return b.top > 150 && b.top < 700; }); return r ? { id: r.dataset.messageId, top: Math.round(r.getBoundingClientRect().top) } : null; })()`;
      const was = await who.run<{ id: string; top: number } | null>(mark);
      // As near the end as this, the conversation still follows it.
      if (!was || (await who.run<number>(TO_THE_END)) < 200) return;
      for (let i = 0; i < 10; i++) {
        await Bun.sleep(250);
        const top = await who.run<number | null>(
          `(() => { const r = ${who.row(was.id)}; return r ? Math.round(r.getBoundingClientRect().top) : null; })()`,
        );
        if (top === null) return;
        const end = await who.run<number>(TO_THE_END);
        if (Math.abs(top - was.top) > 3 && end > 60) {
          await problem(who, `what was read above moved ${top - was.top} px by itself (${await who.said(was.id)})`);
          return;
        }
      }
    },
  ],
  "back to the end": [
    8,
    async (who) => {
      const [x, y] = await who.run<[number, number]>(
        "(() => { const c = window.__soak.column().getBoundingClientRect(); return [c.x + c.width / 2, 450]; })()",
      );
      for (let i = 0; i < 8; i++)
        await who.page.cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: 1500 });
      await Bun.sleep(200);
      who.up = false;
    },
  ],
  "lose the connection": [
    2.5,
    async (who) => {
      const quietly = who.roll.next() < 0.3;
      if (quietly) await who.run("window.__soak.die()");
      await who.net(true);
      if (!quietly) await who.run("window.__soak.cut()");
      const n = who.roll.upTo(3);
      for (let i = 0; i < n; i++) await who.write(said(who));
      await Bun.sleep(500 + who.roll.upTo(7_000));
      await who.net(false);
      // A line that died without a word is dropped when the browser says the network changed.
      await who.run("window.dispatchEvent(new Event('online'))");
      if (quietly) await who.run("window.__soak.cut()");
    },
  ],
  "send as the line drops": [
    2,
    async (who) => {
      const sending = who.write(said(who));
      await Bun.sleep(who.roll.upTo(150));
      await who.net(true);
      await who.run("window.__soak.cut()");
      await sending;
      await Bun.sleep(300 + who.roll.upTo(1_500));
      await who.net(false);
      await who.run("window.dispatchEvent(new Event('online'))");
    },
  ],
  "another conversation": [
    5,
    async (who, side) => {
      const back = who.at as Channel;
      await who.go(side);
      if (who.roll.next() < 0.5) await who.write(said(who));
      await Bun.sleep(500 + who.roll.upTo(5_000));
      await who.go(back);
    },
  ],
  "look away": [
    3,
    async (who) => {
      await who.run("window.__soak.hide(true)");
      await Bun.sleep(1_000 + who.roll.upTo(6_000));
      await who.run("window.__soak.hide(false)");
    },
  ],
  reload: [
    1,
    async (who) => {
      if (who.roll.next() < 0.5) await who.write(said(who));
      await who.page.open(`${org}/c/${who.at?.id}`, "window.__soak.rows().length > 0");
      who.up = false;
    },
  ],
};
const weight = Object.values(DEEDS).reduce((n, [w]) => n + w, 0);
const pick = (who: Person): string => {
  let at = who.roll.next() * weight;
  for (const [name, [w]] of Object.entries(DEEDS)) {
    at -= w;
    if (at < 0) return name;
  }
  return "write";
};

const log: string[] = [];
const note = (who: Person, what: string) => log.push(`${clock()} ${who.name} ${what}`);

async function live(who: Person, side: Channel, end: number) {
  while (Date.now() < end) {
    const deed = pick(who);
    who.done[deed] = (who.done[deed] ?? 0) + 1;
    note(who, deed);
    try {
      await DEEDS[deed]?.[1](who, side);
    } catch (error) {
      if (who.offline) await who.net(false);
      if (error instanceof Slip) {
        slips.push(`${clock()} ${who.name} ${deed}: ${error.message}`);
        await who.clear();
        continue;
      }
      await problem(who, `${deed}: ${error instanceof Miss ? error.message : String(error)}`);
    }
    await who.clear();
    await Bun.sleep(100 + who.roll.upTo(900));
  }
}

/** How a stored reaction shows. */
const emojiOf = (r: string) => (r === "+1" ? "👍" : r === "-1" ? "👎" : r);
/** What the server has in a conversation, for `who`: what was said, not who came and went, with its threads' counts. */
async function read(who: Person, id: string): Promise<Told[]> {
  const { messages } = (await who.call(api(`/channels/${id}/messages?limit=100&include=replies`))) as {
    messages: Told[];
  };
  return messages.filter((m) => !m.threadId && !m.meta?.notice);
}
const thread = async (who: Person, channel: Channel, id: string) =>
  ((await who.call(api(`/channels/${channel.id}/messages?limit=100&threadId=${id}`))).messages as Told[]).filter(
    (m) => m.id !== id && !m.meta?.notice,
  );

/** What each page holds once its garbage is collected: MB of memory, and nodes. */
async function weighs(): Promise<string> {
  const each = [];
  for (const p of people) {
    await p.page.cdp("HeapProfiler.collectGarbage");
    const { usedSize } = await p.page.cdp<{ usedSize: number }>("Runtime.getHeapUsage");
    const { nodes } = await p.page.cdp<{ nodes: number }>("Memory.getDOMCounters");
    each.push(`${p.name} ${Math.round(usedSize / 1048576)} MB ${nodes} nodes`);
  }
  return each.join(", ");
}

/** Everything on its way is there: the agents silent, nothing waiting to be sent, and the server's list still. */
async function calm(channel: Channel) {
  for (const p of people) {
    await p.net(false);
    await p.run("window.__soak.hide(false)");
    await p.clear();
  }
  let last = "";
  const from = Date.now();
  for (let still = 0; still < 8; ) {
    await Bun.sleep(500);
    const now = JSON.stringify([answers, await read(people[0] as Person, channel.id)]);
    // On screen alone: a conversation left with a message on its way keeps the row as it was, hidden, until shown again.
    const unsent = await Promise.all(
      people.map((p) =>
        p.run<string[]>(
          `[...document.querySelectorAll('article[data-message-id^="local-"]')].filter((a) => a.checkVisibility()).map((a) => a.textContent.slice(0, 80))`,
        ),
      ),
    );
    still = writing === 0 && now === last && unsent.every((list) => list.length === 0) ? still + 1 : 0;
    last = now;
    // The longest answer takes half a minute, and one may follow it.
    if (Date.now() - from < 120_000) continue;
    const why = [
      writing && `${writing} answers being written`,
      unsent.flat().length && `unsent: ${unsent.flat().join(" | ")}`,
    ];
    await problem(
      null,
      `not at rest in #${channel.name} after two minutes: ${why.filter(Boolean).join("; ") || "the list keeps changing"}`,
    );
    return;
  }
}

const plain = (s: string) =>
  s
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** Its words are there, a mention read as the name it draws. */
const says = (shown: string, body: string) =>
  body
    .slice(0, 200)
    .split(/@\S*/)
    .every((part) => plain(shown).includes(plain(part)));

/** The screen of `who`, on `channel`, against the server's own answer to them. */
async function against(who: Person, channel: Channel, when: string) {
  let wrong: string[] = [];
  // What a screen asks for as it comes back has a moment to arrive.
  for (let tries = 0; tries < 12; tries++) {
    wrong = [];
    const told = await read(who, channel.id);
    const shown = await who.run<Shown[]>("window.__soak.facts()");
    const there = told.slice(-shown.length || told.length);
    const [ids, wanted] = [shown.map((s) => s.id), there.map((m) => m.id)];
    if (ids.join() !== wanted.join()) {
      const missing = wanted.filter((id) => !ids.includes(id));
      const extra = ids.filter((id) => !wanted.includes(id));
      wrong.push(
        `the list differs (${ids.length} shown, ${told.length} there): missing ${missing.map((id) => `${id} "${told.find((m) => m.id === id)?.body.slice(0, 40)}"`).join(", ") || "none"}; extra ${extra.map((id) => `${id} "${shown.find((s) => s.id === id)?.words.slice(0, 40)}"`).join(", ") || "none"}${missing.length + extra.length ? "" : "; same ones, another order"}`,
      );
    }
    for (const m of there) {
      const s = shown.find((x) => x.id === m.id);
      if (!s) continue;
      const name = m.body.slice(0, 24).replace(/\s+/g, " ");
      if (m.author.type === "person" && !m.deletedAt && !says(s.words, m.body))
        wrong.push(`"${name}" says "${s.words.slice(0, 120)}", not "${m.body.slice(0, 80)}"`);
      const pills = (m.reactions ?? [])
        .map((r) => `${emojiOf(r.reaction)} ${r.count}${r.userIds.includes(who.id) ? " mine" : ""}`)
        .sort()
        .join(", ");
      if (
        s.pills
          .map((p) => p.replace(/^(\S+?)\s*(\d+)/, "$1 $2"))
          .sort()
          .join(", ") !== pills
      )
        wrong.push(
          `"${name}" shows reactions [${s.pills.join(", ")}], the server has [${pills}]; heard ${JSON.stringify(await who.run(`window.__soak.told(${JSON.stringify(m.id)})`))}`,
        );
      const count = m.replies?.count ?? 0;
      const line = Number(/\d+/.exec(s.replies)?.[0] ?? 0);
      if (line !== count) wrong.push(`"${name}" shows "${s.replies}" of ${count} replies`);
      const readers = m.delivery?.readCount ?? 0;
      if (Number(/\d+/.exec(s.read)?.[0] ?? 0) !== readers)
        wrong.push(
          `"${name}" shows read "${s.read}", not ${readers}; heard ${JSON.stringify(await who.run(`window.__soak.told(${JSON.stringify(m.id)})`))}`,
        );
    }
    if (!wrong.length) return true;
    await Bun.sleep(500);
  }
  for (const w of wrong.slice(0, 6)) await problem(who, `${when}, #${channel.name}: ${w}`);
  return false;
}

/** The longest thread, open beside the conversation: its answers as the server has them. */
async function inThread(who: Person, channel: Channel) {
  const [root] = (await read(who, channel.id)).sort((a, b) => (b.replies?.count ?? 0) - (a.replies?.count ?? 0));
  if (!root?.replies?.count) return;
  await who.go(channel, root.id);
  let wrong = "";
  for (let tries = 0; tries < 12; tries++) {
    const told = await thread(who, channel, root.id);
    const shown = (await who.run<{ id: string; words: string }[]>("window.__soak.beside()")).filter(
      (s) => s.id !== root.id,
    );
    wrong =
      shown.map((s) => s.id).join() !== told.map((m) => m.id).join()
        ? `its thread shows ${shown.length} answers of ${told.length}, or in another order`
        : (told
            .filter((m) => m.author.type === "person" && !m.deletedAt)
            .find((m) => !says(shown.find((s) => s.id === m.id)?.words ?? "", m.body))
            ?.body.replace(/^/, "its thread doesn't say ") ?? "");
    if (!wrong) break;
    await Bun.sleep(500);
  }
  if (wrong) await problem(who, `#${channel.name}: ${wrong}`);
  await who.go(channel);
}

/** The unread marks of the sidebar against the server's. */
async function marks(who: Person, when: string) {
  let wrong: string[] = [];
  for (let tries = 0; tries < 12; tries++) {
    wrong = [];
    type Row = {
      id: string;
      name: string;
      isMember: boolean;
      muted?: boolean;
      unreadCount?: number;
      mentionCount?: number;
    };
    const { channels: list } = (await who.call(api("/channels"))) as { channels: Row[] };
    const side = await who.run<[string, boolean, string][]>("window.__soak.side()");
    for (const c of list) {
      const row = side.find(([href]) => href === `${org}/c/${c.id}`);
      if (!row) continue;
      const unread = c.isMember && !c.muted && (c.unreadCount ?? 0) > 0;
      if (row[1] !== unread)
        wrong.push(`#${c.name} looks ${row[1] ? "unread" : "read"}, the server counts ${c.unreadCount}`);
      if (Number(/\d+/.exec(row[2])?.[0] ?? 0) !== (c.mentionCount ?? 0))
        wrong.push(`#${c.name} shows ${row[2] || "no"} mentions, not ${c.mentionCount}`);
    }
    if (!wrong.length) return true;
    await Bun.sleep(500);
  }
  for (const w of wrong.slice(0, 4)) await problem(who, `${when}: ${w}`);
  return false;
}

/** What is only as it was drawn, not what the conversation says: the clock, a name's line by what is above. */
const bare = (s: Shown) => {
  const still = (words: string) =>
    words
      // Asked once, on the screen where it was.
      .replace(/Want to know the moment .*Not now/, "")
      .replace(/\u00b7\s*(now|\d+ (min|h|d)\w*( ago)?)/g, "")
      .replace(/\b\d{1,2}:\d{2}(\s?[AP]M)?/g, "")
      .replace(/\s+/g, " ")
      .trim();
  return { ...s, replies: still(s.replies), words: still(s.words) };
};
/** Where two texts part, with a little of each around it. */
const apart = (a: string, b: string) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return `"…${a.slice(Math.max(0, i - 40), i + 80)}" and anew "…${b.slice(Math.max(0, i - 40), i + 80)}"`;
};

/** The same person opens the same conversation in a browser that never saw it: the two have to read the same. */
async function anew(who: Person, channel: Channel) {
  const fresh = await app.openAs(who.call, true);
  try {
    await fresh.open(`${org}/c/${channel.id}`, "window.__soak.rows().length > 0");
    let wrong: string[] = [];
    for (let tries = 0; tries < 12; tries++) {
      wrong = [];
      const [now, then] = await Promise.all([
        who.run<Shown[]>("window.__soak.facts()"),
        fresh.run<Shown[]>("window.__soak.facts()"),
      ]);
      for (const f of then.map(bare)) {
        const s = now.map(bare).find((x) => x.id === f.id);
        if (!s) wrong.push(`opened anew it also has "${f.words.slice(0, 60)}"`);
        else if (JSON.stringify(s) !== JSON.stringify(f))
          wrong.push(
            `reads ${apart(JSON.stringify(s), JSON.stringify(f))}; heard ${JSON.stringify(await who.run(`window.__soak.told(${JSON.stringify(f.id)})`))}`,
          );
      }
      if (
        now
          .slice(-then.length)
          .map((s) => s.id)
          .join() !== then.map((s) => s.id).join()
      )
        wrong.push("another order than opened anew");
      if (!wrong.length) return true;
      await Bun.sleep(700);
    }
    for (const w of wrong.slice(0, 4)) await problem(who, `beside a new page, #${channel.name}: ${w.slice(0, 6000)}`);
    return false;
  } finally {
    await fresh.close();
  }
}

/** Whatever each wrote is on the server: once, as they left it, and not if they deleted it. */
async function kept(channel: Channel) {
  const all = await read(people[0] as Person, channel.id);
  const under: Told[] = [];
  for (const m of all.filter((m) => m.replies?.count))
    under.push(...(await thread(people[0] as Person, channel, m.id)));
  for (const who of people) {
    let before = "";
    for (const w of who.written.filter((w) => w.channelId === channel.id)) {
      const copies = (w.thread ? under : all).filter((m) => m.body.startsWith(w.tag) && m.author.id === who.id);
      if (w.gone) {
        if (copies.some((m) => !m.deletedAt)) await problem(who, `${w.tag} was deleted and is there`);
        continue;
      }
      if (copies.length !== 1)
        await problem(who, `${w.tag} is on the server ${copies.length} times ("${w.body.slice(0, 60)}")`);
      else if (copies[0]?.body.trim() !== w.body.trim())
        await problem(who, `${w.tag} says "${copies[0]?.body.slice(0, 80)}", not "${w.body.slice(0, 80)}"`);
      if (w.thread || !copies[0]) continue;
      if (copies[0].createdAt < before) await problem(who, `${w.tag} is before one written before it`);
      before = copies[0].createdAt;
    }
  }
}

async function watched(when: string) {
  for (const who of people)
    for (const [what, ms, still] of await who.run<[string, number, boolean?][]>("window.__soak.trouble()"))
      await problem(who, `${when}: ${what} for ${ms} ms${still ? ", and still" : ""}`);
}

async function soak() {
  const [ana, rui] = people as [Person, Person];
  const end = began + Number(flags.minutes) * 60_000;
  const side = await newChannel();
  await ana.call(api(`/channels/${side.id}/messages`), { body: "Here for what isn't about the release" });
  let first = true;
  for (let round = 1; Date.now() < end; round++) {
    const channel = await newChannel();
    await app.owner(api(`/channels/${channel.id}/messages`), { body: `Round ${round}` });
    for (const p of people) {
      if (first) await p.page.open(`${org}/c/${channel.id}`, "window.__soak.rows().length > 0");
      await p.go(channel);
    }
    first = false;
    const until = Math.min(end, Date.now() + Number(flags.round) * 1000);
    await Promise.all(people.map((p) => live(p, side, until)));
    const had = problems.length;
    const settling = Date.now();
    await calm(channel);
    const settled = Math.round((Date.now() - settling) / 1000);
    await watched(`round ${round}`);
    for (const p of people) {
      await p.go(channel);
      await DEEDS["back to the end"]?.[1](p, side);
      await p.move(3, 3);
    }
    for (const p of people) await against(p, channel, "at rest");
    await kept(channel);
    for (const p of people) await inThread(p, channel);
    // Unread marks: each elsewhere in turn while the other writes, says a name and takes one back.
    for (const [away, other] of [
      [rui, ana],
      [ana, rui],
    ] as const) {
      await away.go(side);
      await other.write(said(other));
      await other.write(`@${away === rui ? "rui" : "ana"} ${said(other)}`);
      await Bun.sleep(1_500);
      await marks(away, "away from it");
      await away.go(channel);
      await Bun.sleep(1_000);
      await marks(away, "back in it");
      await marks(other, "there all along");
    }
    for (const p of people) await against(p, channel, "after the marks");
    for (const p of people) await anew(p, channel);
    await watched(`round ${round}, at rest`);
    const count = (await read(ana, channel.id)).length;
    console.log(
      `${clock()} round ${round}: ${count} messages, ${answers} answers so far, at rest in ${settled} s, ${problems.length - had ? `${problems.length - had} problems` : "all as the server says"}; ${await weighs()}`,
    );
    writeFileSync(join(OUT, "deeds.log"), `${log.join("\n")}\n`);
  }
}

/** `--only hover`: a message comes under a pointer already resting there, and has its actions. */
async function hover() {
  const [ana, rui] = people as [Person, Person];
  const channel = await newChannel();
  for (let i = 0; i < 25; i++) await app.owner(api(`/channels/${channel.id}/messages`), { body: `Before ${i}` });
  for (const p of people) {
    await p.page.open(`${org}/c/${channel.id}`, "window.__soak.rows().length > 0");
    await p.go(channel);
  }
  const last = "window.__soak.rows().at(-1)";
  const counts: Record<string, [number, number]> = {};
  /** Not where a pointer can reach them: under the box, or past the end. */
  const out: string[] = [];
  /** The row came under a pointer that never moved. */
  const rested: Record<string, number> = {};
  const times = Number(flags.times);
  for (let i = 0; i < times; i++) {
    for (const [kind, act] of [
      ["just sent", async () => (await ana.write("where the pointer rests")).tag],
      ["reached while on its way", async () => await onItsWay()],
      ["just received", async () => (await rui.write("from someone else")).tag],
      ["just edited", async () => await edited()],
      ["with an agent writing", async () => await amid()],
    ] as [string, () => Promise<string>][]) {
      if (kind === "with an agent writing" && i % 5) continue;
      // Where the last row stands is where the next one comes: the conversation follows its end.
      const reachable = `window.__soak.middle(${last})?.there`;
      // A long answer is held at its first line: the end is a turn of the wheel away.
      if (!(await ana.comes(reachable, 300))) await DEEDS["back to the end"]?.[1](ana, channel);
      if (!(await ana.comes(reachable, 5_000))) {
        await problem(ana, `the end isn't in view before ${kind}: ${await ana.bar(last)}`);
        continue;
      }
      const rest = await ana.run<{ x: number; y: number } | null>(`window.__soak.middle(${last})`);
      if (rest) await ana.move(rest.x + 3 - (i % 7), rest.y + ana.roll.upTo(5) * 10 - 20);
      const tag = await act();
      const row = `window.__soak.rows().find((r) => r.textContent.includes(${JSON.stringify(tag)}))`;
      if (!(await ana.comes(`${row} && !${row}.dataset.messageId.startsWith("local-")`, 10_000))) {
        await problem(ana, `${kind}: ${tag} never came`);
        continue;
      }
      await Bun.sleep(ana.roll.upTo(120));
      const seen = counts[kind] ?? [0, 0];
      counts[kind] = seen;
      seen[0] += 1;
      // Already under it: not a move more, first. Elsewhere: the pointer goes there.
      const under = await ana.run<boolean>(`${row}?.matches(":hover") ?? false`);
      if (under) rested[kind] = (rested[kind] ?? 0) + 1;
      const got = await ana.reach(row, under);
      if (got === "seen") continue;
      if (got === "away") {
        const why = await ana.run<string>(
          `(() => { const b = ${row}?.getBoundingClientRect(); return b ? Math.round(b.top) + " to " + Math.round(b.bottom) + " of " + innerHeight : "gone"; })()`,
        );
        out.push(`${kind} ${tag} ${why}`);
        continue;
      }
      seen[1] += 1;
      await problem(
        ana,
        `${kind}: ${tag} has no actions, the pointer ${under ? "resting there" : "just come"}: ${await ana.bar(row)}`,
      );
    }
    if (i % 25 === 24)
      console.log(`${clock()} ${i + 1}: ${JSON.stringify(counts)}, out of reach ${JSON.stringify(out)}`);
  }
  async function edited() {
    const mine = ana.written.at(-1) as Written;
    const { messages } = await ana.call(api(`/channels/${channel.id}/messages?limit=100`));
    const one = (messages as Told[]).find((m) => m.body.startsWith(mine.tag));
    await ana.call(
      api(`/messages/${one?.id}`),
      { version: one?.editedAt ?? one?.createdAt, body: `${mine.tag} edited ${i()}`, attachments: [], notify: false },
      "PATCH",
    );
    await Bun.sleep(80);
    return mine.tag;
  }
  function i() {
    return ana.roll.upTo(10_000);
  }
  /** The pointer comes while the server hasn't answered, and stays. */
  async function onItsWay() {
    const slow = (latency: number) =>
      ana.page.cdp("Network.emulateNetworkConditions", {
        offline: false,
        latency,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
    await slow(600);
    const { tag } = await ana.write("on its way");
    const row = `window.__soak.rows().find((r) => r.textContent.includes(${JSON.stringify(tag)}))`;
    for (let n = 0; n < 8; n++) {
      const at = await ana.run<{ x: number; y: number } | null>(`window.__soak.middle(${row})`);
      if (at) await ana.move(at.x, at.y);
      await Bun.sleep(30);
    }
    await slow(0);
    return tag;
  }
  async function amid() {
    const agent = agents[0] as (typeof agents)[number];
    await rui.write(`@${agent.handle ?? agent.name.toLowerCase()} a long one, please`);
    for (let n = 0; writing === 0 && n < 60; n++) await Bun.sleep(100);
    await Bun.sleep(400);
    return (await ana.write("while it writes")).tag;
  }
  console.log(JSON.stringify(counts), rested, out);
}

const finish = async (code: number) => {
  writeFileSync(join(OUT, "deeds.log"), `${log.join("\n")}\n`);
  writeFileSync(
    join(OUT, "report.json"),
    `${JSON.stringify({ seed: flags.seed, minutes: (Date.now() - began) / 60_000, answers, deeds: Object.fromEntries(people.map((p) => [p.name, p.done])), written: Object.fromEntries(people.map((p) => [p.name, p.number])), problems, slips, complaints: [...complaints] }, null, 2)}\n`,
  );
  console.log(
    `seed ${flags.seed}, ${Math.round((Date.now() - began) / 60_000)} min: ${people.map((p) => `${p.name} wrote ${p.number}, did ${Object.values(p.done).reduce((a, b) => a + b, 0)}`).join("; ")}; ${answers} answers; ${problems.length} problems, ${slips.length} slips, ${complaints.size} complaints of the pages (${OUT})`,
  );
  model.stop(true);
  return app.stop(code);
};
setUp()
  .then(() => (flags.only === "hover" ? hover() : soak()))
  .then(
    () => finish(problems.length ? 1 : 0),
    (error) => {
      console.error(error);
      return finish(1);
    },
  );
