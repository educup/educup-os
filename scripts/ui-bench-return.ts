/**
 * The web app back after an hour, in headless Chrome on a busy workspace (apps/server/scripts/perf/seed.ts): what it
 * reads again, in how many requests, and how long until what was said meanwhile is on screen and live events come.
 *
 *   bun run --cwd apps/web build
 *   bun scripts/ui-bench-return.ts <seeded folder> [--times 5] [--dist <dir>] [--out <json>] [--against <json>]
 *
 * Two returns, each from a channel with five more visited before it:
 * - `tab`: the page was hidden for an hour, its connection up all along;
 * - `sleep`: the computer slept for an hour. Its connection died without a word: the page still has it as open, and
 *   nothing comes nor goes through it.
 * `--who <text>` also prints who asked for each address that holds it (a build of `--minify false`).
 * The hour is the page's clock moved on, not waited. Someone writes in that channel and in another one meanwhile.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { openApp } from "./ui-bench-app";

const { values: flags, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    times: { type: "string", default: "5" },
    dist: { type: "string" },
    out: { type: "string" },
    against: { type: "string" },
    who: { type: "string" },
  },
});
const seeded = positionals[0];
if (!seeded || !existsSync(join(seeded, "seed.json"))) {
  console.error(
    "usage: bun scripts/ui-bench-return.ts <seeded folder> [--times n] [--dist dir] [--out f] [--against f]",
  );
  process.exit(2);
}

/** In the page before the app: a clock that can be moved on, a page that can be hidden, a socket that can die quietly. */
const before = `(() => {
  let ahead = 0;
  const now = Date.now.bind(Date);
  const Real = Date;
  window.Date = class extends Real {
    constructor(...a) { if (a.length) super(...a); else super(now() + ahead); }
    static now() { return now() + ahead; }
  };
  let hidden = false;
  Object.defineProperty(Document.prototype, "hidden", { configurable: true, get: () => hidden });
  Object.defineProperty(Document.prototype, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
  const sockets = new Set();
  const Socket = window.WebSocket;
  window.__opened = [];
  window.WebSocket = class extends Socket {
    constructor(...a) {
      super(...a);
      sockets.add(this);
      this.addEventListener("message", (e) => { if (this.dead) e.stopImmediatePropagation(); });
      this.addEventListener("open", () => window.__opened.push(performance.now()));
      this.addEventListener("close", () => sockets.delete(this));
    }
    send(...a) { if (!this.dead) super.send(...a); }
  };
  window.__away = {
    hide(on) { hidden = on; document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); window.dispatchEvent(new Event(on ? "blur" : "focus")); },
    kill() { for (const s of sockets) s.dead = true; },
    later(ms) { ahead += ms; },
  };
})();`;

const app = await openApp({ seeded, dist: flags.dist, cpu: 1, before });
const { run, until, seed, on, owner, person } = app;

interface Back {
  /** After the page shows: what was said meanwhile here is on screen, a new message comes on its own. */
  saidMs: number;
  liveMs: number;
  requests: number;
  /** The same address asked more than once. */
  twice: number;
  kb: number;
  /** The last answer's arrival. */
  quietMs: number;
}
const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0;

async function main() {
  const org = `/org/${seed.orgId}`;
  const api = (path: string) => `/api/app/organizations/${seed.orgId}${path}`;
  const { channels } = (await owner(api("/channels"))) as {
    channels: { id: string; name: string; visibility: string }[];
  };
  const open = channels.filter((c) => c.visibility === "public");
  const here = open.find((c) => c.id === seed.channelId) ?? open[0];
  const others = open.filter((c) => c !== here).slice(0, 5);
  if (!here || !others[0]) throw new Error("the seed has no channels");

  const invited = await owner(api("/invitations"), { email: "rui@example.com", roleIds: [] });
  const rui = person();
  await rui("/api/auth/sign-up/email", { email: "rui@example.com", password: "correct horse battery", name: "rui" });
  await rui(`/api/app/invitations/${String(invited.url).split("/invite/")[1]}/accept`, {});
  for (const c of [here, others[0]]) await rui(api(`/channels/${c.id}/join`), {}).catch(() => {});
  const say = (channelId: string, body: string) => rui(api(`/channels/${channelId}/messages`), { body });

  const asked = new Map<string, { url: string; at: number }>();
  let list: { path: string; ms: number; kb: number }[] = [];
  /** When the page showed again; 0 before the first time. */
  let began = 0;
  type Stack = { callFrames: { functionName: string; lineNumber: number }[]; parent?: Stack };
  const callers = (stack?: Stack): string[] =>
    stack ? [...stack.callFrames.map((f) => f.functionName || `line ${f.lineNumber}`), ...callers(stack.parent)] : [];
  if (flags.who) {
    await app.cdp("Debugger.enable");
    await app.cdp("Debugger.setAsyncCallStackDepth", { maxDepth: 12 });
  }
  on("Network.requestWillBeSent", (p, s) => {
    const { requestId, request } = p as { requestId: string; request: { url: string; method: string } };
    if (flags.who && began && s === app.sessionId && request.url.includes(flags.who))
      console.log(
        `  ${Date.now() - began} ms ${request.url.slice(-60)}\n    ${callers(
          (p as { initiator: { stack?: Stack } }).initiator.stack,
        )
          .join(" < ")
          .slice(0, 900)}`,
      );
    if (s === app.sessionId && request.url.includes("/api/"))
      asked.set(requestId, { url: `${request.method} ${request.url}`, at: Date.now() });
  });
  // Called off (a read for a page just left): not one it waited for.
  on("Network.loadingFailed", (p, s) => {
    if (s === app.sessionId) asked.delete((p as { requestId: string }).requestId);
  });
  on("Network.loadingFinished", (p, s) => {
    const { requestId, encodedDataLength } = p as { requestId: string; encodedDataLength: number };
    const one = asked.get(requestId);
    if (s !== app.sessionId || !one) return;
    asked.delete(requestId);
    const path = one.url.replace(app.base, "").replaceAll(String(seed.orgId), ":org");
    list.push({ path, ms: Date.now() - began, kb: encodedDataLength / 1024 });
  });

  const messages = "[...document.querySelectorAll('article[data-message-id]')].some((a) => a.checkVisibility())";
  const go = async (id: string) => {
    const path = `${org}/c/${id}`;
    await run(
      `(() => { const a = document.querySelector('a[href="${path}"]'); if (a) a.click(); else { history.pushState({}, "", "${path}"); dispatchEvent(new PopStateEvent("popstate")); } })()`,
    );
    await until(`location.pathname === "${path}" && ${messages}`, "performance.now()", 20_000);
    await Bun.sleep(300);
  };
  const seen = (text: string) =>
    `[...document.querySelectorAll('article[data-message-id]')].some((a) => a.innerText.includes(${JSON.stringify(text)}))`;
  const settled = async (quiet: number, limit = 25_000) => {
    const from = Date.now();
    for (
      let last = Date.now(), n = list.length;
      Date.now() - last < quiet && Date.now() - from < limit;
      await Bun.sleep(50)
    )
      if (list.length !== n || asked.size > 0) [last, n] = [Date.now(), list.length];
  };

  await app.open(`${org}/c/${here.id}`, messages);
  await Bun.sleep(2_500);
  const all: Record<string, Back[]> = { tab: [], sleep: [] };
  const read: Record<string, Record<string, number>> = {};
  for (let n = 1; n <= Number(flags.times); n++)
    for (const how of ["tab", "sleep"]) {
      for (const c of others) await go(c.id);
      await go(here.id);
      await settled(1_000);
      await run("window.__away.hide(true)");
      if (how === "sleep") await run("window.__away.kill()");
      const [said, live] = [`said meanwhile ${how} ${n}`, `said after ${how} ${n}`];
      await say(here.id, said);
      await say(others[0].id, `elsewhere ${n}`);
      await Bun.sleep(700);
      await run("window.__away.later(3_600_000)");
      // A hidden tab still hears its server, once a minute at the least.
      if (how === "tab") {
        await say(others[0].id, `still here ${n}`);
        await Bun.sleep(700);
      }
      asked.clear();
      list = [];
      began = Date.now();
      await run(
        "(() => { window.__at = performance.now(); window.__opened.length = 0; window.__away.hide(false); })()",
      );
      const saidMs = await until(seen(said), "window.__at", 30_000);
      // Live again: a message sent now comes. Sent once the socket is there, or at once when it never went.
      if (how === "sleep") await until("window.__opened.length > 0", "window.__at", 30_000);
      const socket = how === "sleep" ? await run<number>("window.__opened[0] - window.__at") : 0;
      await settled(how === "sleep" ? 5_500 : 1_500);
      const quietMs = Math.max(0, ...list.map((r) => r.ms));
      const got = list;
      await say(here.id, live);
      await until(seen(live), "performance.now()", 20_000);
      const times: Record<string, number> = {};
      for (const r of got) times[r.path] = (times[r.path] ?? 0) + 1;
      all[how]?.push({
        saidMs,
        liveMs: socket,
        requests: got.length,
        twice: Object.values(times).reduce((sum, t) => sum + t - 1, 0),
        kb: got.reduce((sum, r) => sum + r.kb, 0),
        quietMs,
      });
      read[how] = times;
      const last = all[how]?.at(-1);
      console.log(
        `${how} ${n}: ${JSON.stringify(last && Object.fromEntries(Object.entries(last).map(([k, v]) => [k, Math.round(v)])))}`,
      );
    }

  const now = Object.fromEntries(
    Object.entries(all).map(([how, rows]) => [
      how,
      Object.fromEntries(
        (["saidMs", "liveMs", "requests", "twice", "kb", "quietMs"] as const).map((k) => [
          k,
          Math.round(median(rows.map((r) => r[k]))),
        ]),
      ),
    ]),
  );
  const old = flags.against ? JSON.parse(readFileSync(flags.against, "utf8")).now : undefined;
  console.log(
    "| Back from | Said meanwhile shows, ms | Connected again, ms | Requests | Asked twice | KB | Last answer, ms |",
  );
  console.log("| --- | --- | --- | --- | --- | --- | --- |");
  for (const [how, row] of Object.entries(now))
    console.log(
      `| ${how} | ${Object.entries(row)
        .map(([k, v]) => (old ? `${old[how]?.[k]} → ${v}` : v))
        .join(" | ")} |`,
    );
  for (const [how, times] of Object.entries(read)) {
    console.log(`\n${how}, the last time:`);
    for (const [path, count] of Object.entries(times).sort((a, b) => b[1] - a[1]))
      console.log(`  ${count}  ${path.slice(0, 150)}`);
  }
  if (flags.out) writeFileSync(resolve(flags.out), `${JSON.stringify({ now, all, read }, null, 2)}\n`);
}

main().then(
  () => app.stop(0),
  (error) => {
    console.error(error);
    return app.stop(1);
  },
);
