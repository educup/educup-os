/**
 * What a person does in a row, on the built web app in headless Chrome: the very first press of a visit, two presses in
 * quick succession, a press whose code is late or gone, no network, a second account, and other people and agents at work
 * meanwhile. Each case says what it left in a few words, so two builds are read side by side (`--against`).
 *
 *   bun scripts/ui-walk-cases.ts <seeded folder> --out <json> [--dist <dir>] [--against <json>] [--only <text>] [--port 4311]
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { openApp } from "./ui-bench-app";
import { IN_PAGE, MOD, walker } from "./ui-walk-page";

const { values: flags, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    dist: { type: "string" },
    out: { type: "string" },
    against: { type: "string" },
    only: { type: "string" },
    port: { type: "string" },
    pictures: { type: "string" },
  },
});
const seeded = positionals[0];
if (!seeded || !existsSync(join(seeded, "seed.json"))) {
  console.error("usage: bun scripts/ui-walk-cases.ts <seeded folder> --out <json> [--dist dir] [--only text]");
  process.exit(2);
}
/** A model that answers slowly enough to be seen at work, in OpenAI's shape. */
let slowly = 60;
const model = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    if (!new URL(req.url).pathname.endsWith("/chat/completions")) return Response.json({ data: [{ id: "bench" }] });
    const { stream } = (await req.json()) as { stream?: boolean };
    const words =
      "The build is green and **every check** ran.\n\n- first point\n- second, with `code`\n\nThat is all there is to say about it for now.";
    const base = { id: crypto.randomUUID(), created: Math.floor(Date.now() / 1000), model: "bench" };
    const usage = { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 };
    if (!stream)
      return Response.json({
        ...base,
        object: "chat.completion",
        choices: [{ index: 0, message: { role: "assistant", content: words }, finish_reason: "stop" }],
        usage,
      });
    const parts = [
      ...(words.match(/.{1,8}/gs) ?? []).map((content) => ({ delta: { content }, finish_reason: null })),
      { delta: {}, finish_reason: "stop" },
    ];
    const enc = new TextEncoder();
    return new Response(
      new ReadableStream({
        async start(out) {
          const say = (c: object) =>
            out.enqueue(enc.encode(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", ...c })}\n\n`));
          try {
            for (const p of parts) {
              say({ choices: [{ index: 0, ...p }] });
              await Bun.sleep(slowly);
            }
            say({ choices: [], usage });
            out.enqueue(enc.encode("data: [DONE]\n\n"));
            out.close();
          } catch {}
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  },
});

const app = await openApp({
  seeded,
  dist: flags.dist,
  cpu: 1,
  before: IN_PAGE,
  port: flags.port ? Number(flags.port) : undefined,
});
const { cdp, on, owner, person, seed, run, site } = app;
const w = await walker(app);
const org = `/org/${seed.orgId}`;
const api = (path: string) => `/api/app/organizations/${seed.orgId}${path}`;

// ── Pressing what a name says ──
const by = (kind: string, name: string, where = "", nth = 0) =>
  `window.__walk.by(${JSON.stringify(kind)}, ${JSON.stringify(name)}, ${JSON.stringify(where)}, ${nth})`;
const at = async (what: string, limit?: number) => {
  const spot = await w.spot(what, limit);
  if (!spot) throw new Error(`not there: ${what.slice(12, 120)}`);
  return spot;
};
const click = async (what: string, button: "left" | "right" = "left", limit?: number) => {
  const { x, y } = await at(what, limit);
  await w.click(x, y, button);
};
const hover = async (what: string, ms = 0) => {
  const { x, y } = await at(what);
  await w.mouse("mouseMoved", x, y);
  if (ms) await Bun.sleep(ms);
};
const type = (text: string) => cdp("Input.insertText", { text });
const keys = async (text: string) => {
  for (const c of text) await w.key(c);
};
const layers = async () => (await w.look()).layers.map((l) => l.slice(0, 110));
const focus = async () => (await w.look()).focus;
const there = (expression: string) => run<boolean>(`Boolean(${expression})`);
const row = (text: string, nth = 0) =>
  `[...document.querySelectorAll('article[data-message-id]')].filter((a) => a.checkVisibility() && a.innerText.includes(${JSON.stringify(text)}))[${nth}]`;
const inRow = (text: string, selector: string) => `${row(text)}?.querySelector(${JSON.stringify(selector)})`;
const box = "[...document.querySelectorAll('textarea[id^=\"composer-\"]')].find((b) => b.checkVisibility())";
const value = () => run<string>(`(${box})?.value`);
const until = async (done: string, limit = 6_000) => {
  const from = Date.now();
  while (Date.now() - from < limit) {
    if (await there(done).catch(() => false)) return true;
    await Bun.sleep(50);
  }
  return false;
};

/** The sidebar's "+", then its menu's first entry. */
const newChannel = async () => {
  await hover(by("button", "^channels$", "nav"));
  await click(by("button", "new channel|add channel|create", "nav"));
  await click(by("menuitem", "new channel|create", "[role=menu]"));
};

/** The address opened as a visit starts, its messages and box there: what a person waits for before they press. */
const visit = async (path: string) => {
  await w.load(path);
  if (/\/c\/|\/dm\//.test(path))
    await until(`${box} && document.querySelector('article[data-message-id]')?.checkVisibility()`, 15_000);
  await w.settle();
};

/** The app's own files made late, or gone as after a deploy, or everything gone as with no network. */
let files: "here" | "late" | "gone" = "here";
await cdp("Fetch.enable", { patterns: [{ urlPattern: "*/assets/*" }] });
on("Fetch.requestPaused", async (p) => {
  const { requestId } = p as { requestId: string };
  if (files === "late") await Bun.sleep(1_500);
  if (files === "gone") await cdp("Fetch.fulfillRequest", { requestId, responseCode: 404 }).catch(() => {});
  else await cdp("Fetch.continueRequest", { requestId }).catch(() => {});
});
const network = (offline: boolean) =>
  cdp("Network.emulateNetworkConditions", { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

type Case = [name: string, run: () => Promise<unknown>];
const cases: Case[] = [];
const it = (name: string, does: () => Promise<unknown>) => cases.push([name, does]);

const { channels } = await owner(api("/channels"));
const { agents } = await owner(api("/agents"));
const quiet = channels.find((c: { id: string }) => c.id !== seed.channelId);
let next = channels.filter((c: { id: string }) => c.id !== seed.channelId)[1];
const channel = `${org}/c/${quiet.id}`;
const general = `${org}/c/${seed.channelId}`;

// ── Somebody else, and agents that answer ──
const invited = await owner(api("/invitations"), { email: "rui@example.com", roleIds: [] });
const rui = person();
await rui("/api/auth/sign-up/email", {
  email: "rui@example.com",
  password: "correct horse battery",
  name: "Rui Prado",
});
await rui(`/api/app/invitations/${String(invited.url).split("/invite/")[1]}/accept`, {});
for (const id of [quiet.id, seed.channelId]) await rui(api(`/channels/${id}/join`), {}).catch(() => {});
// The second conversation: the first other one anybody may join.
for (const c of channels.filter((c: { id: string }) => c.id !== seed.channelId && c.id !== quiet.id)) {
  const joined = await rui(api(`/channels/${c.id}/join`), {}).then(
    () => true,
    () => false,
  );
  if (!joined) continue;
  next = c;
  break;
}
const anas = (await owner(api("/members"))).members.find(
  (m: { name: string }) => m.name === seed.name || /ana/i.test(m.name),
);
const key = await owner(api("/credentials"), {
  provider: "custom",
  label: "bench",
  apiKey: "bench",
  endpoint: { style: "openai", baseURL: `http://127.0.0.1:${model.port}/v1`, models: [{ id: "bench" }] },
});
const agent = agents[0];
await owner(api(`/agents/${agent.id}`), { model: `custom:${key.id}:bench`, credentialId: key.id }, "PATCH");
const say = (who: typeof rui, channelId: string, body: string, more: object = {}) =>
  who(api(`/channels/${channelId}/messages`), { body, ...more });
const mine = await say(owner, quiet.id, "mine, the first to be pressed");
const theirs = await say(rui, quiet.id, "theirs, the first to be pressed");
const threaded = await say(rui, quiet.id, "a thread starts here");
for (let i = 1; i <= 3; i++) await say(rui, quiet.id, `reply ${i} in it`, { threadId: threaded.id });
await Bun.sleep(800);

// ── The very first press of a visit ──
it("first: the pointer over a message brings its bar, and its emoji opens and answers", async () => {
  await visit(channel);
  await hover(row("theirs, the first"));
  const bar = await until(
    `${inRow("theirs, the first", ".ac-msg__actions")}?.querySelectorAll("button").length > 1`,
    800,
  );
  await click(by("button", "react", ".ac-msg__actions"));
  await w.settle();
  const open = await layers();
  const into = await focus();
  await keys("tada");
  await w.settle();
  await w.key("Enter");
  await w.settle();
  return {
    bar,
    open,
    into,
    reacted: await run(`${row("theirs, the first")}?.innerText.includes("🎉")`),
    after: await layers(),
    focus: await focus(),
  };
});
it("first: right click on a message", async () => {
  await visit(channel);
  await click(row("mine, the first"), "right");
  await w.settle();
  const open = await layers();
  await w.key("ArrowDown");
  const second = await focus();
  await w.key("Escape");
  await w.settle();
  return { open, second, closed: await layers(), focus: await focus() };
});
it("first: Tab from the box back to the last message's bar, Enter on More, arrows, Escape", async () => {
  await visit(channel);
  await run(`${box}.focus()`);
  const path: string[] = [];
  for (let i = 0; i < 14; i++) {
    await w.key("Tab", MOD.shift);
    const f = await focus();
    path.push(f);
    if (/More|Reply|React/.test(f)) break;
  }
  await w.key("Enter");
  await w.settle();
  const open = await layers();
  const inside = await focus();
  await w.key("Escape");
  await w.settle();
  return { path, open, inside, focus: await focus() };
});
for (const [key, how] of [
  ["Enter", "Enter"],
  [" ", "Space"],
  ["ArrowDown", "ArrowDown"],
] as const)
  it(`first: the channel's name opened with ${how}`, async () => {
    await visit(channel);
    await w.key("Tab");
    await run(`${by("button", `^${quiet.name}$`, ".channel__header")}.focus({ focusVisible: true })`);
    await w.key(key);
    await w.settle();
    const open = await layers();
    const inside = await focus();
    await w.key("Escape");
    await w.settle();
    return { open, inside, focus: await focus() };
  });
it("first: a tip on the header's button, by pointer and by keys", async () => {
  await visit(channel);
  await hover(by("button", "details", ".channel__header"), 1_200);
  const byPointer = await layers();
  await w.mouse("mouseMoved", 720, 400);
  await Bun.sleep(400);
  const left = await layers();
  await run(`${by("button", "details", ".channel__header")}.focus()`);
  await w.key("Tab", MOD.shift);
  await Bun.sleep(1_000);
  return { byPointer, left, byKeys: await layers(), focus: await focus() };
});
it("first: a face hovered shows its card, and a press opens it", async () => {
  await visit(channel);
  await hover(inRow("theirs, the first", ".ac-msg__avatar button, .ac-msg__avatar"), 1_200);
  const card = await layers();
  await w.mouse("mouseMoved", 720, 3);
  await Bun.sleep(700);
  const gone = await layers();
  await click(inRow("theirs, the first", ".ac-msg__avatar button, .ac-msg__avatar"));
  await w.settle();
  const pressed = await layers();
  await w.key("Escape");
  await w.settle();
  return { card, gone, pressed, focus: await focus() };
});
it("first: Ctrl+K and typing at once loses no letter", async () => {
  await visit(channel);
  await w.key("k", MOD.ctrl);
  await keys("general");
  await w.settle();
  const typed = await run<string>("document.activeElement?.value");
  const open = (await layers()).map((l) => l.slice(0, 60));
  await w.key("Enter");
  await w.settle();
  return { typed, open, path: (await w.look()).path === general, box: await value() };
});
it("first: / : and @ in the box", async () => {
  await visit(channel);
  const out: Record<string, unknown> = {};
  for (const [name, text] of [
    ["mention", "@ru"],
    ["emoji", ":tad"],
    ["command", "/"],
  ] as const) {
    await run(`${box}.focus()`);
    for (const c of text) await type(c);
    await w.settle();
    const open = await run<string>(
      `[...document.querySelectorAll('[role=listbox]')].filter((e) => e.checkVisibility()).map((e) => e.innerText.replace(/\\s+/g, " ").slice(0, 70)).join(" | ")`,
    );
    await w.key("Enter");
    await w.settle();
    out[name] = { open, value: await value() };
    await run(
      `(() => { const b = ${box}; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(b, ""); b.dispatchEvent(new Event("input", { bubbles: true })); })()`,
    );
    await w.key("Escape");
    await w.settle();
  }
  return out;
});
it("first: New channel from the sidebar, named and made", async () => {
  await visit(channel);
  await newChannel();
  await w.settle();
  const open = await layers();
  const into = await focus();
  await keys("walked");
  await w.settle();
  await w.key("Enter");
  await w.settle(400);
  const after = await w.look();
  return {
    open,
    into,
    after: after.layers.map((l) => l.slice(0, 80)),
    made: await there(by("link", "^walked", "nav")),
    title: after.title,
  };
});
it("first: my own menu, and the status from it", async () => {
  await visit(channel);
  await click('document.querySelector(".sidebar__user, .sidebar__me, .sidebar footer button")');
  await w.settle();
  const open = await layers();
  await click(by("*", "status", "[role=dialog],[role=menu]"));
  await w.settle();
  const dialog = await layers();
  await w.key("Escape");
  await w.settle();
  return { open, dialog, focus: await focus(), after: await layers() };
});

// ── Two in quick succession ──
it("quick: a menu's button pressed twice", async () => {
  await visit(channel);
  const { x, y } = await at(by("button", `^${quiet.name}$`, ".channel__header"));
  await w.click(x, y);
  await w.click(x, y);
  await Bun.sleep(600);
  return { open: await layers(), focus: await focus() };
});
it("quick: from one open menu to another's button", async () => {
  await visit(channel);
  await click(by("button", `^${quiet.name}$`, ".channel__header"));
  await Bun.sleep(120);
  const { x, y } = await run<{ x: number; y: number }>(
    `(() => { const r = ${by("button", "search", ".channel__header")}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
  );
  await w.click(x, y);
  await Bun.sleep(700);
  const once = { open: await layers(), focus: await focus() };
  await w.click(x, y);
  await Bun.sleep(500);
  return { once, twice: { open: await layers(), focus: await focus() } };
});
it("quick: right click on one message, then on another", async () => {
  await visit(channel);
  await click(row("mine, the first"), "right");
  await Bun.sleep(150);
  const { x, y } = await run<{ x: number; y: number }>(
    `(() => { const r = ${row("theirs, the first")}.getBoundingClientRect(); return { x: r.x + 120, y: r.y + r.height / 2 }; })()`,
  );
  await w.click(x, y, "right");
  await Bun.sleep(700);
  return { open: await layers() };
});
it("quick: a thread opened, then another conversation at once, then Back", async () => {
  await visit(channel);
  await click(
    `${row("a thread starts here")}?.parentElement.querySelector('[class*="thread"] button, button[class*="thread"], a[class*="thread"]') ?? ${by("*", "3 replies")}`,
  );
  await Bun.sleep(60);
  await click(by("link", `^${next.name}`, "nav"));
  await w.settle();
  const there1 = await w.look();
  await run("history.back()");
  await w.settle();
  const back = await w.look();
  await run("history.back()");
  await w.settle();
  return {
    next: there1.path.includes(next.id),
    panels: there1.panels.slice(0, 80),
    back: back.path.replace(quiet.id, "#").slice(-30),
    again: (await w.look()).path.slice(-20),
  };
});
it("quick: ten conversations walked by keys and clicks land on the last", async () => {
  await visit(channel);
  const list = channels.slice(0, 10) as { id: string; name: string }[];
  for (const c of list) {
    await run(`document.querySelector('nav a[href="${org}/c/${c.id}"]')?.click()`);
    await Bun.sleep(35);
  }
  await w.settle();
  const last = list.at(-1);
  return {
    path: (await w.look()).path.endsWith(last?.id ?? "?"),
    header: await run(
      `[...document.querySelectorAll(".channel__header")].filter((h) => h.checkVisibility()).map((h) => h.innerText.split("\\n")[0])`,
    ).then((h) => (h as string[]).join() === last?.name),
    focus: await focus().then((f) => f.includes(last?.name ?? "?")),
  };
});

// ── Pressed while its code is still coming, or gone ──
const lateOnes: [string, string, () => Promise<unknown>][] = [
  ["my account's settings", channel, () => click(by("link", "^settings$", "nav"))],
  [
    "a page never opened (calendar)",
    channel,
    () =>
      run(
        `(() => { history.pushState({}, "", ${JSON.stringify(`${org}/calendar`)}); dispatchEvent(new PopStateEvent("popstate")); })()`,
      ),
  ],
  [
    "the new channel's dialog",
    channel,
    async () => {
      await newChannel();
    },
  ],
  ["a new agent", `${org}/agents`, () => click(by("*", "new agent|add agent|create agent|hire", "main"))],
];
for (const [what, from, press] of lateOnes)
  for (const how of ["late", "gone", "offline"] as const)
    it(`${how}: ${what}`, async () => {
      await cdp("Network.clearBrowserCache");
      await visit(from);
      if (how === "offline") await network(true);
      else files = how;
      await press().catch(() => {});
      await Bun.sleep(500);
      const early = await w.look();
      await Bun.sleep(how === "late" ? 2_500 : 2_000);
      const then = await w.look();
      const main = await run<string>(`document.querySelector("main")?.innerText.replace(/\\s+/g, " ").slice(0, 130)`);
      files = "here";
      await network(false);
      await Bun.sleep(300);
      const retry = `${by("button", "try again|retry|reload")}`;
      let retried: unknown = "no button";
      if (await there(retry)) {
        await click(retry);
        await w.settle();
        const look = await w.look();
        retried = {
          layers: look.layers.map((l) => l.slice(0, 80)),
          main: await run<string>(`document.querySelector("main")?.innerText.replace(/\\s+/g, " ").slice(0, 90)`),
        };
      }
      return {
        early: early.layers.map((l) => l.slice(0, 60)),
        later: then.layers.map((l) => l.slice(0, 90)),
        notices: then.notices,
        main,
        path: then.path.replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "#"),
        retried,
      };
    });
it("offline: a menu, an emoji and a message still answer", async () => {
  await visit(channel);
  await network(true);
  await click(row("mine, the first"), "right");
  await w.settle();
  const menu = (await layers()).map((l) => l.slice(0, 60));
  await w.key("Escape");
  await w.settle();
  await hover(row("theirs, the first"));
  await click(by("button", "react", ".ac-msg__actions"));
  await w.settle();
  const emoji = (await layers()).map((l) => l.slice(0, 60));
  await w.key("Escape");
  await w.settle();
  await run(`${box}.focus()`);
  await type("written with no network");
  await w.key("Enter");
  await Bun.sleep(900);
  const said = await run<string>(`${row("written with no network")}?.innerText.replace(/\\s+/g, " ")`);
  await network(false);
  const went = await until(
    `${row("written with no network")} && !${row("written with no network")}.dataset.messageId.startsWith("local-")`,
    25_000,
  );
  return { menu, emoji, said: said?.replace(/\d+:\d+ [AP]M/, "T"), went };
});

// ── Others at work ──
it("beside: a message arrives while a menu is open, and the menu stays where it was", async () => {
  await visit(channel);
  await click(row("mine, the first"), "right");
  await w.settle();
  const before = await run<string>(`JSON.stringify(document.querySelector("[role=menu]")?.getBoundingClientRect())`);
  await say(rui, quiet.id, "came while a menu was open");
  await until(row("came while a menu was open"));
  await Bun.sleep(300);
  const after = await run<string>(`JSON.stringify(document.querySelector("[role=menu]")?.getBoundingClientRect())`);
  await w.key("ArrowDown");
  const inside = await focus();
  await w.key("Escape");
  await w.settle();
  return { shown: await there(row("came while a menu was open")), moved: before !== after, inside };
});
it("beside: a message arrives while mine is being edited", async () => {
  await say(owner, quiet.id, "mine, to be edited");
  await visit(channel);
  await click(row("mine, to be edited"), "right");
  await click(by("menuitem", "^edit", "[role=menu]"));
  await w.settle();
  await type(" and more");
  const editing = await focus();
  await say(rui, quiet.id, "came while editing");
  await until(row("came while editing"));
  await Bun.sleep(300);
  const still = await focus();
  const text = await run<string>("document.activeElement?.value ?? ''");
  await click(by("button", "^save$", "[role=dialog]"));
  await w.settle();
  return {
    editing,
    still,
    text,
    saved: await there(row("and more")),
    after: (await layers()).map((l) => l.slice(0, 90)),
    focus: await focus(),
  };
});
it("beside: scrolled up, new messages don't move the page, and the round button says how many", async () => {
  await visit(general);
  const s = `[...document.querySelectorAll(".channel__messages, .channel__scroll, [class*=channel__] ")].find((e) => e.checkVisibility() && e.scrollHeight > e.clientHeight + 200 && getComputedStyle(e).overflowY !== "visible")`;
  const { x, y } = { x: 700, y: 400 };
  await w.mouse("mouseMoved", x, y);
  for (let i = 0; i < 6; i++) {
    await cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: -400 });
    await Bun.sleep(120);
  }
  await w.settle();
  const first = `(() => { const a = [...document.querySelectorAll('article[data-message-id]')].find((e) => e.checkVisibility() && e.getBoundingClientRect().top > 150); return a.dataset.messageId + "@" + Math.round(a.getBoundingClientRect().top); })()`;
  const before = await run<string>(first);
  for (const n of [1, 2, 3]) await say(rui, seed.channelId as string, `came while reading above ${n}`);
  await Bun.sleep(1_500);
  const after = await run<string>(first);
  const pill = await run<string>(
    `[...document.querySelectorAll(".channel__latest-at button, .channel__latest-at")].filter((e) => e.checkVisibility()).map((e) => (e.getAttribute("aria-label") ?? e.innerText).replace(/\\s+/g, " ")).join("|")`,
  );
  void s;
  await click('[...document.querySelectorAll(".channel__latest-at button")].find((e) => e.checkVisibility())');
  await w.settle(400);
  return {
    same: before === after,
    before,
    after,
    pill,
    down: await until(row("came while reading above 3"), 3_000),
    left: await run(
      `[...document.querySelectorAll(".channel__latest-at button")].filter((e) => e.checkVisibility()).length`,
    ),
  };
});
it("beside: replies arrive while their thread slides in", async () => {
  await visit(channel);
  await click(`${by("*", "3 replies|replies")}`);
  await say(rui, quiet.id, "reply while it slid", { threadId: threaded.id });
  await w.settle(400);
  const panel = await run<string>(
    `[...document.querySelectorAll(".thread-panel, [class*=thread-panel]")].filter((e) => e.checkVisibility()).map((e) => (e.innerText.match(/reply [^\\n]*/g) ?? []).join(","))[0]`,
  );
  await w.key("Escape");
  await w.settle();
  return {
    panel,
    closed: await run(`[...document.querySelectorAll(".thread-panel")].filter((e) => e.checkVisibility()).length`),
    focus: await focus(),
    path: (await w.look()).path.includes("thread"),
  };
});
it("beside: unread marks and counts agree with the server, here and after reading", async () => {
  await visit(channel);
  for (const n of [1, 2]) await say(rui, next.id, `@${anas?.handle ?? "ana"} unread ${n}`);
  const { channels: all } = await owner(api("/channels"));
  await Bun.sleep(1_200);
  const mark = `(() => { const a = document.querySelector('nav a[href="${org}/c/${next.id}"]'); return { words: a?.innerText.replace(/\\s+/g, " "), label: a?.getAttribute("aria-label"), unread: a?.className.includes("unread") || a?.hasAttribute("data-unread") || Boolean(a?.querySelector("[class*=unread],[class*=badge],[class*=count]")) }; })()`;
  const before = await run(mark);
  const said = all.find((c: { id: string }) => c.id === next.id);
  await click(`document.querySelector('nav a[href="${org}/c/${next.id}"]')`);
  await w.settle();
  await Bun.sleep(1_500);
  const { channels: read } = await owner(api("/channels"));
  const now = read.find((c: { id: string }) => c.id === next.id);
  return {
    before,
    server: [said.unreadCount, said.mentionCount],
    after: await run(mark),
    serverAfter: [now.unreadCount, now.mentionCount],
    divider: await run(`[...document.querySelectorAll(".channel__unread")].filter((e) => e.checkVisibility()).length`),
  };
});
it("beside: the inbox's count agrees with the server, and reading there clears it", async () => {
  await visit(channel);
  const count = `document.querySelector('nav a[href*="/notifications"]')?.innerText.replace(/\\s+/g, " ")`;
  const { count: server } = await owner(api("/notifications/count")).catch(() => ({ count: null }));
  const shown = await run<string>(count);
  await click(`document.querySelector('nav a[href*="/notifications"]')`);
  await w.settle(400);
  const rows = await run<number>(`document.querySelectorAll(".ib-item, .ib-row").length`);
  await click('document.querySelector(".ib-item, .ib-row")');
  await w.settle(400);
  const { count: after } = await owner(api("/notifications/count")).catch(() => ({ count: null }));
  return {
    shown,
    server,
    rows,
    shownAfter: await run<string>(count),
    after,
    path: (await w.look()).path.replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "#"),
  };
});
it("beside: an agent answers while I write and open menus", async () => {
  slowly = 90;
  await visit(channel);
  await run(`${box}.focus()`);
  await type(`@${agent.handle} how is the build?`);
  await w.key("Escape");
  await w.key("Enter");
  const thinking = await until(
    `document.querySelector(".ac-msg--streaming, [class*=working], .ac-msg--agent[aria-busy=true]")`,
    15_000,
  );
  await type("typed while it answers");
  await click(row("mine, the first"), "right").catch(() => {});
  await w.settle();
  const menu = (await layers()).length;
  await w.key("Escape");
  const answered = await until(row("That is all there is to say about it"), 25_000);
  await Bun.sleep(1_500);
  return {
    thinking,
    menu,
    answered,
    draft: await value(),
    leftWorking: await run(`document.querySelectorAll(".ac-msg--streaming").length`),
    once: await run(
      `[...document.querySelectorAll('article[data-message-id]')].filter((a) => a.innerText.includes("That is all there is to say")).length`,
    ),
    notices: (await w.look()).notices,
  };
});
it("beside: my message read by another says so", async () => {
  await visit(channel);
  await run(`${box}.focus()`);
  await type("read me please");
  await w.key("Enter");
  await until(`${row("read me please")} && !${row("read me please")}.dataset.messageId.startsWith("local-")`);
  const id = await run<string>(`${row("read me please")}.dataset.messageId`);
  await rui(api(`/channels/${quiet.id}/receipts`), { read: [id], delivered: [id] }).catch((e: Error) => e.message);
  await Bun.sleep(1_200);
  return {
    row: await run<string>(`${row("read me please")}?.innerText.replace(/\\s+/g, " ").replace(/\\d+:\\d+ [AP]M/, "T")`),
    labels: await run(
      `[...${row("read me please")}.querySelectorAll("[aria-label],[title]")].map((e) => e.getAttribute("aria-label") ?? e.title).filter((t) => /read|deliver|seen|sent/i.test(t))`,
    ),
  };
});
// ── The ways in, with nobody signed in ──
const nobody = async (path: string) => {
  // Nothing of the app alive: a page still signed in would say its session ended, and go to the sign-in by itself.
  await cdp("Page.navigate", { url: "about:blank" });
  await Bun.sleep(300);
  await cdp("Network.clearBrowserCookies");
  await w.load(path);
  await w.settle(300);
};
const told = async () => {
  const look = await w.look();
  return {
    path: hide(look.path),
    keys: look.keys,
    focus: look.focus,
    words: (await run<string>("document.body.innerText.replace(/\\s+/g, ' ')")).slice(0, 260),
  };
};
const hide = (text: string) =>
  text.replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "#").replaceAll(/(invite\/)[^/?]+/g, "$1#");
const signedIn = async () => {
  await cdp("Network.setCookies", {
    cookies: [...owner.jar].map(([name, value]) => ({ name, value, domain: "127.0.0.1", path: "/" })),
  });
};
for (const [name, path] of [
  ["the sign-in page", "/login"],
  ["the sign-up page", "/signup"],
  ["a password's reset", "/reset-password"],
  ["an invitation that isn't one", "/invite/not-a-token"],
  ["a conversation's address", channel],
  ["the terms", "/terms"],
] as const)
  it(`way in: ${name}`, async () => {
    await nobody(path);
    const seen = await told();
    const tabs: string[] = [];
    for (let i = 0; i < 8; i++) {
      await w.key("Tab");
      tabs.push(await focus());
    }
    await signedIn();
    return { ...seen, tabs };
  });
it("way in: an invitation, read signed out and taken by a new person", async () => {
  const { url } = await owner(api("/invitations"), { email: "nia@example.com", roleIds: [] });
  await nobody(`/invite/${String(url).split("/invite/")[1]}`);
  const seen = await told();
  await signedIn();
  return seen;
});
it("way in: signed in by keys alone, and the words of the app are there", async () => {
  await nobody("/login");
  for (let i = 0; i < 12 && !(await focus()).includes("input email"); i++) await w.key("Tab");
  await type("rui@example.com");
  await w.key("Enter");
  await w.settle(500);
  if (!(await focus()).includes("password")) for (let i = 0; i < 4; i++) await w.key("Tab");
  const second = await focus();
  await run(`document.querySelector("input[type=password]")?.focus()`);
  await keys("correct horse battery");
  await w.key("Enter");
  await until(`document.querySelector("nav a[href*='/c/']")`, 15_000);
  await w.settle(600);
  const inside = await told();
  await click(by("button", "^account", ""));
  await w.settle();
  const menu = await layers();
  await run("history.back()");
  await w.settle(500);
  const back = await told();
  await signedIn();
  return { second, inside, menu, back: [back.path, back.keys] };
});

// ── Shortcuts ──
for (const [page, path, pressed] of [
  ["tasks", `${org}/issues`, ["n", "/"]],
  ["wiki", `${org}/wiki`, ["n", "/"]],
  ["drive", `${org}/drive`, ["/", "ctrl+a"]],
  ["calendar", `${org}/calendar`, ["d", "w", "m", "a", "t", "ArrowRight", "n"]],
  ["routines", `${org}/routines`, ["n", "/"]],
  ["inbox", `${org}/notifications`, ["ArrowDown", "ArrowDown", "Enter", "Escape"]],
] as const)
  it(`keys: ${page}`, async () => {
    const out: Record<string, unknown> = {};
    await w.load(path);
    await w.settle(400);
    for (const [i, one] of pressed.entries()) {
      if (one.startsWith("ctrl+")) await w.key(one.slice(5), MOD.ctrl);
      else await w.key(one);
      await w.settle();
      const look = await w.look();
      out[`${i} ${one}`] = [
        hide(look.path),
        look.focus,
        look.layers.map((l) => l.slice(0, 60)),
        look.panels.slice(0, 60),
      ];
      if (look.layers.length > 0) {
        await w.key("Escape");
        await w.settle();
        const after = await w.look();
        out[`${i} ${one}, Escape`] = [after.focus, after.layers.map((l) => l.slice(0, 60))];
      } else if (look.focus.includes("input")) {
        await w.key("Escape");
        await w.settle();
        await run("document.activeElement?.blur()");
      }
    }
    return out;
  });

// ── Drags ──
const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
  await w.mouse("mouseMoved", from.x, from.y);
  const held = { button: "left", buttons: 1 };
  await w.mouse("mousePressed", from.x, from.y, { ...held, clickCount: 1 });
  for (let i = 1; i <= 12; i++) {
    await w.mouse("mouseMoved", from.x + ((to.x - from.x) * i) / 12, from.y + ((to.y - from.y) * i) / 12, held);
    await Bun.sleep(25);
  }
  await Bun.sleep(150);
  await w.mouse("mouseReleased", to.x, to.y, { button: "left", buttons: 0, clickCount: 1 });
  await w.settle(500);
};
const middle = (expression: string) =>
  run<{ x: number; y: number }>(
    `(() => { const r = (${expression}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + Math.min(r.height / 2, 60) }; })()`,
  );
it("drag: a task to the next column, and the server has it there", async () => {
  await w.load(`${org}/issues`);
  await w.settle(500);
  const cols = `[...document.querySelectorAll("[data-col]:not(.is-folded)")].filter((c) => c.checkVisibility())`;
  const card = `${cols}.find((c) => c.querySelector("[data-slot]"))?.querySelector("[data-slot] a, [data-slot] article, [data-slot] > *")`;
  const from = await middle(card);
  const name = await run<string>(`(${card}).innerText.replace(/\\s+/g, " ").slice(0, 60)`);
  const names = () =>
    run<string[]>(
      `${cols}.map((c) => c.querySelector("h2")?.innerText + ":" + [...c.querySelectorAll("[data-slot]")].some((s) => s.innerText.replace(/\\s+/g, " ").startsWith(${JSON.stringify(name)})))`,
    );
  const before = await names();
  const to = await run<{ x: number; y: number }>(
    `(() => { const all = ${cols}; const i = all.findIndex((c) => c.querySelector("[data-slot]")); const r = all[i + 1].getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + 110 }; })()`,
  );
  await drag(from, to);
  const after = await names();
  const path = hide((await w.look()).path);
  await w.load(`${org}/issues`);
  await w.settle(500);
  return { before, after, path, reloaded: await names(), layers: await layers() };
});
it("drag: hours of the calendar, for a new event", async () => {
  await w.load(`${org}/calendar`);
  await w.settle(500);
  await drag({ x: 760, y: 420 }, { x: 760, y: 520 });
  const open = await layers();
  const into = await focus();
  await w.key("Escape");
  await w.settle();
  return { open: open.map((l) => l.slice(0, 80)), into, after: await layers() };
});

// ── Back and forward, and what stays after leaving ──
it("back: through a conversation, its thread, a task, a setting, and forward again", async () => {
  await visit(channel);
  const seen = async () => {
    const look = await w.look();
    return `${hide(look.path)} | ${look.panels.slice(0, 50)} | ${look.layers.length}`;
  };
  const path = [await seen()];
  const go: (() => Promise<unknown>)[] = [
    () => click(`${by("*", "replies")}`),
    () => click(by("link", `^${next.name}`, "nav")),
    () => click(by("link", "^tasks", "nav")),
    () => click(`document.querySelector('main a[href*="/issues/"]')`),
    () => w.key("Escape"),
    () => click(by("link", "settings", "nav")),
    () => click(`document.querySelectorAll('a[href*="/settings/"]')[3]`),
  ];
  for (const step of go) {
    await step().catch((e: Error) => path.push(e.message.slice(0, 60)));
    await w.settle(300);
    path.push(await seen());
  }
  const back: string[] = [];
  for (let i = 0; i < 6; i++) {
    await run("history.back()");
    await w.settle(300);
    back.push(await seen());
  }
  const forward: string[] = [];
  for (let i = 0; i < 6; i++) {
    await run("history.forward()");
    await w.settle(300);
    forward.push(await seen());
  }
  return { path, back, forward };
});
for (const [what, open] of [
  ["a menu", () => click(by("button", `^${quiet.name}$`, ".channel__header"))],
  ["a right click's menu", () => click(row("mine, the first"), "right")],
  [
    "the emoji",
    async () => {
      await hover(row("theirs, the first"));
      await click(by("button", "react", ".ac-msg__actions"));
    },
  ],
  ["the new channel's dialog", () => newChannel()],
  ["a tip", () => hover(by("button", "details", ".channel__header"), 900)],
  ["the go-to", () => w.key("k", MOD.ctrl)],
] as [string, () => Promise<unknown>][])
  it(`leaving: Back with ${what} open leaves nothing over the next page`, async () => {
    await visit(channel);
    await click(by("link", `^${next.name}`, "nav"));
    await w.settle();
    await run("history.back()");
    await w.settle();
    await open();
    await w.settle();
    const was = (await layers()).length;
    await run("history.back()");
    await w.settle(400);
    const look = await w.look();
    return {
      was,
      path: hide(look.path),
      layers: look.layers.map((l) => l.slice(0, 60)),
      inert: look.inert,
      body: await run(`getComputedStyle(document.body).pointerEvents + document.body.style.overflow`),
      focus: look.focus,
    };
  });
it("back: from another site, with the box focused, a draft in it and messages sent meanwhile", async () => {
  await visit(channel);
  await run(`${box}.focus()`);
  await type("before I left");
  // Another page of its own, as another site is: the browser may put this one aside whole.
  await w.load("/terms");
  await say(rui, quiet.id, "said while I was away");
  await run("history.back()");
  const shown = await until(row("said while I was away"), 8_000);
  await w.settle();
  return { shown, focus: await focus(), draft: (await value())?.includes("before I left") };
});
it("quick: a tab of the right hand's page pressed as the page opens never takes the app away", async () => {
  await cdp("Network.clearBrowserCache");
  await w.load(`${org}/agents/${agents[0].id}`);
  await run(
    `(() => { window.__gone = 0; const look = () => { if (!document.querySelector(".shell")?.checkVisibility()) window.__gone++; requestAnimationFrame(look); }; look(); })()`,
  );
  await click(by("tab", "^memory", "main"));
  await w.settle();
  return { gone: (await run<number>("window.__gone")) > 0, focus: await focus() };
});
it("drafts: what I was writing is there after another conversation, a reload and another page", async () => {
  await visit(channel);
  await run(`${box}.focus()`);
  await type("half a thought");
  await click(by("link", `^${next.name}`, "nav"));
  await w.settle();
  const other = await value();
  await run("history.back()");
  await w.settle();
  const back = await run(
    `[...document.querySelectorAll('textarea[id^="composer-"]')].find((b) => b.checkVisibility())?.value`,
  );
  await visit(channel);
  const reloaded = await value();
  await click(by("link", "^tasks", "nav"));
  await w.settle();
  await run("history.back()");
  await w.settle();
  return { other, back, reloaded, after: await value() };
});
it("a second account added and switched to, then back", async () => {
  await rui("/api/auth/sign-in/email", { email: "rui@example.com", password: "correct horse battery" });
  await visit(channel);
  const ok = await run<string>(
    `fetch("/api/auth/sign-in/email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "rui@example.com", password: "correct horse battery" }) }).then((r) => String(r.status))`,
  );
  await visit(channel);
  const who = `fetch("/api/app/me").then((r) => r.json()).then((m) => m.user.name)`;
  const now = await run<string>(who);
  const page = await w.look();
  await click(by("button", "workspace menu", "nav"));
  await w.settle();
  const menu = await layers();
  return { ok, now, path: page.path === channel, menu, mine: await there(row("mine, the first")) };
});

async function main() {
  const out: Record<string, { left: unknown; noise: string[]; keys: string[] }> = {};
  for (const [name, does] of cases) {
    if (flags.only && !new RegExp(flags.only).test(name)) continue;
    // A case that stopped halfway may have left nobody signed in.
    if (/^(?!first)/.test(name)) await signedIn();
    w.noise();
    const left = await does().catch((error: Error) => `stopped: ${error.message.slice(0, 200)}`);
    const look = await w.look().catch(() => null);
    if (flags.pictures)
      await w.picture(join(flags.pictures, `case-${name.replaceAll(/\W+/g, "-").slice(0, 60)}.png`)).catch(() => {});
    files = "here";
    await network(false);
    out[name] = { left, noise: w.noise(), keys: look?.keys ?? [] };
    console.log(
      `\n· ${name}\n  ${JSON.stringify(left).slice(0, 1200)}${out[name].noise.length ? `\n  noise: ${out[name].noise.join(" | ").slice(0, 400)}` : ""}`,
    );
    if (flags.out) writeFileSync(flags.out, JSON.stringify(out));
  }
  if (!flags.against) return;
  const before = JSON.parse(readFileSync(flags.against, "utf8")) as typeof out;
  console.log("\n== otherwise than before");
  for (const [name, now] of Object.entries(out)) {
    const was = before[name];
    if (was && JSON.stringify(was.left) !== JSON.stringify(now.left))
      console.log(
        `${name}\n  - ${JSON.stringify(was.left).slice(0, 900)}\n  + ${JSON.stringify(now.left).slice(0, 900)}`,
      );
  }
}
void [mine, theirs, site];
try {
  await main();
  model.stop(true);
  await app.stop(0);
} catch (error) {
  console.error(error);
  await app.stop(1);
}
