/**
 * The web app far from its server on a poor network: real delay, a slow line and lost packets under HTTP/2, on a busy
 * workspace (apps/server/scripts/perf/seed.ts). What a person waits for, in ms from what they did.
 *
 *   sudo bash scripts/far-network.sh up
 *   bun run --cwd apps/web build
 *   bun scripts/ui-bench-far.ts <seeded folder> [--times 8] [--only open|again|channel|send|wake] [--dist <dir>]
 *     [--out <json>] [--against <json>] [--trace <step>]
 *     [--line "300 3 2"]
 *   sudo bash scripts/far-network.sh down
 *
 * - `open`: a first visit to a channel's address with nothing kept: the shell, the messages, the live connection;
 * - `again`: the same address opened again another day: a new connection, and what the browser and the app keep;
 * - `channel`: another channel from the sidebar, the first time and the second;
 * - `send`: from Enter until the message is on screen, and until the server has it;
 * - `wake`: an hour asleep: what was said meanwhile is on screen, and live again.
 * `--samples <json>` keeps every time taken, to put several runs together. `--line` is the round trip in ms, the Mbit/s and the % lost each way. What only prepares a step goes on a clear one.
 * Losses fall where they fall, so the middle one is kept and the slowest beside it. `--trace` prints each request of a
 * step: when it was asked and answered.
 */
import { createHash, X509Certificate } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { AWAY, openApp } from "./ui-bench-app";

const { values: flags, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    times: { type: "string", default: "8" },
    only: { type: "string" },
    dist: { type: "string" },
    out: { type: "string" },
    against: { type: "string" },
    trace: { type: "string" },
    samples: { type: "string" },
    line: { type: "string", default: "300 3 2" },
  },
});
const seeded = positionals[0];
if (!seeded || !existsSync(join(seeded, "seed.json"))) {
  console.error("usage: bun scripts/ui-bench-far.ts <seeded folder> [--times n] [--only step] [--against f]");
  process.exit(2);
}
const ADDRESS = "10.177.0.2";
const PORT = "8443";
const work = mkdtempSync(join(os.tmpdir(), "ui-bench-far-"));
const file = (name: string) => join(work, name);
const made = Bun.spawnSync([
  ..."openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 -subj /CN=far".split(" "),
  ...["-addext", `subjectAltName=IP:${ADDRESS}`, "-keyout", file("key"), "-out", file("cert")],
]);
if (made.exitCode !== 0) throw new Error(made.stderr.toString());
const { publicKey } = new X509Certificate(readFileSync(file("cert")));
const trust = createHash("sha256")
  .update(publicKey.export({ type: "spki", format: "der" }))
  .digest("base64");
const proxy = join(import.meta.dir, "far-proxy.mjs");
const near = Bun.spawn(["node", proxy, "near", file("socket"), "4310"], { stdout: "ignore", stderr: "inherit" });
const far = Bun.spawn(
  [
    "sudo",
    "-n",
    "ip",
    "netns",
    "exec",
    "agentes-far",
    "sudo",
    "-n",
    "-u",
    os.userInfo().username,
    process.env.NODE ?? Bun.which("node") ?? "node",
  ].concat([proxy, "far", file("socket"), ADDRESS, PORT, file("key"), file("cert")]),
  { stdout: "ignore", stderr: "inherit" },
);

const app = await openApp({
  seeded,
  dist: flags.dist,
  cpu: 1,
  before: AWAY,
  through: `https://${ADDRESS}:${PORT}`,
  trust,
});
const { run, until, seed, on, owner, person, cdp } = app;
const stop = async (code: number) => {
  near.kill();
  Bun.spawnSync(["sudo", "-n", "kill", String(far.pid)]);
  rmSync(work, { recursive: true, force: true });
  await app.stop(code);
};

const took: Record<string, number[]> = {};
const keep = (name: string, ms: number) => {
  took[name] ??= [];
  took[name].push(Math.round(ms));
};
const middle = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0;
const wants = (step: string) => !flags.only || flags.only.split(",").includes(step);

const line = (values: string) => {
  const set = Bun.spawnSync([
    "sudo",
    "-n",
    "bash",
    join(import.meta.dir, "far-network.sh"),
    "shape",
    ...values.split(" "),
  ]);
  if (set.exitCode !== 0) throw new Error(`far-network.sh isn't up: ${set.stderr}`);
};
const CLEAR = "2 1000 0";

let began = 0;
let asked: { id: string; path: string; at: number; first?: number; done?: number; kb?: number; how?: string }[] = [];
on("Network.requestWillBeSent", (p, s) => {
  const { requestId, request } = p as { requestId: string; request: { url: string; method: string } };
  if (s !== app.sessionId || !request.url.startsWith("http")) return;
  const path = request.url.replace(app.site, "").replaceAll(String(seed.orgId), ":org").slice(0, 150);
  asked.push({ id: requestId, path: `${request.method} ${path}`, at: Date.now() - began });
});
const one = (p: unknown) => asked.find((a) => a.id === (p as { requestId: string }).requestId);
on("Network.responseReceived", (p) => {
  const a = one(p);
  const { response } = p as { response: { protocol?: string; fromDiskCache?: boolean } };
  if (a) Object.assign(a, { first: Date.now() - began, how: response.fromDiskCache ? "kept" : response.protocol });
});
on("Network.loadingFinished", (p) => {
  const a = one(p);
  if (a)
    Object.assign(a, { done: Date.now() - began, kb: (p as { encodedDataLength: number }).encodedDataLength / 1024 });
});
const start = () => {
  asked = [];
  began = Date.now();
};
const trace = (step: string) => {
  if (flags.trace !== step) return;
  console.log(`\n${step}: ${asked.length} requests, ${Math.round(asked.reduce((n, a) => n + (a.kb ?? 0), 0))} KB`);
  for (const a of asked)
    console.log(
      `  ${String(a.at).padStart(6)} ${String(a.first ?? "-").padStart(6)} ${String(a.done ?? "-").padStart(6)} ms ${(a.kb ?? 0).toFixed(1).padStart(7)} KB ${(a.how ?? "").padEnd(8)} ${a.path}`,
    );
};

async function main() {
  const org = `/org/${seed.orgId}`;
  const api = (path: string) => `/api/app/organizations/${seed.orgId}${path}`;
  const { channels } = (await owner(api("/channels"))) as {
    channels: { id: string; name: string; visibility: string }[];
  };
  const open = channels.filter((c) => c.visibility === "public");
  const here = open.find((c) => c.id === seed.channelId) ?? open[0];
  if (!here) throw new Error("the seed has no channels");
  const others = open.filter((c) => c !== here);
  const TIMES = Math.min(Number(flags.times), others.length);
  const invited = await owner(api("/invitations"), { email: "rui@example.com", roleIds: [] });
  const rui = person();
  await rui("/api/auth/sign-up/email", { email: "rui@example.com", password: "correct horse battery", name: "rui" });
  await rui(`/api/app/invitations/${String(invited.url).split("/invite/")[1]}/accept`, {});
  await rui(api(`/channels/${here.id}/join`), {}).catch(() => {});

  const messages = "[...document.querySelectorAll('article[data-message-id]')].some((a) => a.checkVisibility())";
  const shell = "document.querySelector('.sidebar a[href*=\"/c/\"]')?.checkVisibility()";
  const seen = (text: string) =>
    `[...document.querySelectorAll('article[data-message-id]')].some((a) => a.innerText.includes(${JSON.stringify(text)}))`;
  const at = (id: string) =>
    `[...document.querySelectorAll('.channel__header')].some((h) => h.checkVisibility() && h.innerText.includes(${JSON.stringify(channels.find((c) => c.id === id)?.name)})) && ${messages}`;
  const settled = async (quiet: number, limit = 15_000) => {
    const from = Date.now();
    for (let last = from, n = -1; Date.now() - last < quiet && Date.now() - from < limit; await Bun.sleep(50)) {
      const now = asked.length + asked.filter((a) => a.done !== undefined).length;
      if (now !== n) [last, n] = [Date.now(), now];
    }
  };
  const go = async (id: string) => {
    start();
    const path = `${org}/c/${id}`;
    await run(
      `(() => { window.__at = performance.now(); const a = document.querySelector('a[href="${path}"]'); if (a) a.click(); else { history.pushState({}, "", "${path}"); dispatchEvent(new PopStateEvent("popstate")); } })()`,
    );
    return until(at(id), "window.__at", 60_000);
  };
  const load = async (name: string) => {
    // Closed as a person closes it: hidden first, when the app saves what it shows.
    await run("window.__away?.hide(true)");
    await Bun.sleep(600);
    await cdp("Page.navigate", { url: "about:blank" });
    await Bun.sleep(300);
    Bun.spawnSync(["sudo", "-n", "ip", "netns", "exec", "agentes-far", "ss", "-K", "sport", "=", `:${PORT}`]);
    await run("window.__left = true");
    start();
    await cdp("Page.navigate", { url: `${app.site}${org}/c/${here.id}` });
    // The page left answers for a while, and what was asked of it is lost with it.
    while (!(await run<boolean>("!window.__left && document.body !== null").catch(() => false))) await Bun.sleep(50);
    const [a, b] = await Promise.all([until(shell, "0"), until(messages, "0")]);
    keep(`${name}: the sidebar`, a);
    keep(`${name}: the messages`, b);
    // Without the luck of the line in bringing the page itself.
    const page = await run<number>("performance.getEntriesByType('navigation')[0].responseEnd");
    keep(`${name}: the messages, once the page is here`, b - page);
    keep(`${name}: live`, await until("window.__opened.length > 0", "0"));
    await settled(1_500);
    keep(`${name}: last answer`, Math.max(0, ...asked.map((r) => r.done ?? 0)));
    trace(name);
  };

  line(flags.line);
  if (wants("open"))
    for (let n = 0; n < Math.max(1, Math.ceil(TIMES / 2)); n++) {
      await cdp("Network.clearBrowserCache");
      await cdp("Storage.clearDataForOrigin", {
        origin: app.site,
        storageTypes: "indexeddb,local_storage,cache_storage,service_workers",
      });
      await load("open");
    }
  else {
    line(CLEAR);
    await load("warm up");
  }
  line(flags.line);
  if (wants("again")) for (let n = 0; n < Math.max(1, Math.ceil(TIMES / 2)); n++) await load("again");

  if (wants("channel"))
    for (const how of ["first", "second"])
      for (const c of others.slice(0, TIMES)) {
        keep(`channel, ${how}: the messages`, await go(c.id));
        await settled(700, 6_000);
        keep(`channel, ${how}: last answer`, Math.max(0, ...asked.map((r) => r.done ?? 0)));
        trace(`channel ${how}`);
      }

  if (wants("send")) {
    line(CLEAR);
    await go(here.id);
    await settled(1_500);
    line(flags.line);
    for (let n = 0; n < TIMES; n++) {
      const text = `from far away ${n}`;
      await run(`document.querySelector('textarea[id^="composer-"]').focus()`);
      await cdp("Input.insertText", { text });
      await Bun.sleep(400);
      start();
      await run("(() => { window.__at = performance.now(); })()");
      for (const type of ["rawKeyDown", "keyUp"])
        await cdp("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      keep("send: on screen", await until(seen(text), "window.__at"));
      const kept = `[...document.querySelectorAll('article[data-message-id]')].some((a) => a.innerText.includes(${JSON.stringify(text)}) && !a.dataset.messageId.startsWith("local-"))`;
      keep("send: the server has it", await until(kept, "window.__at"));
      trace("send");
      await settled(500, 3_000);
    }
  }

  if (wants("wake"))
    for (let n = 0; n < TIMES; n++) {
      line(CLEAR);
      if (n === 0 && !wants("send")) await go(here.id);
      await settled(1_500);
      line(flags.line);
      await run("window.__away.hide(true); window.__away.kill()");
      const said = `said meanwhile ${n}`;
      await rui(api(`/channels/${here.id}/messages`), { body: said });
      await Bun.sleep(500);
      await run("window.__away.later(3_600_000)");
      start();
      await run(
        "(() => { window.__at = performance.now(); window.__opened.length = 0; window.__away.hide(false); })()",
      );
      keep("wake: what was said", await until(seen(said), "window.__at"));
      keep("wake: live", Math.max(0, (await until("window.__opened.length > 0", "window.__at")) - 0));
      await settled(2_500, 8_000);
      keep("wake: last answer", Math.max(0, ...asked.map((r) => r.done ?? 0)));
      trace("wake");
    }

  type Kept = Record<string, { ms: number; worst: number }>;
  const now: Kept = Object.fromEntries(
    Object.entries(took)
      .filter(([name]) => !name.startsWith("warm up"))
      .map(([name, list]) => [name, { ms: middle(list), worst: Math.max(...list) }]),
  );
  const was = flags.against ? (JSON.parse(readFileSync(flags.against, "utf8")) as Kept) : {};
  console.log("\n| What | The middle one, ms | The slowest, ms |\n| --- | --- | --- |");
  for (const [name, v] of Object.entries(now))
    console.log(
      `| ${name} | ${was[name] ? `${was[name].ms} → ` : ""}${v.ms} | ${was[name] ? `${was[name].worst} → ` : ""}${v.worst} |`,
    );
  if (flags.samples) writeFileSync(flags.samples, JSON.stringify(took));
  if (flags.out) writeFileSync(flags.out, `${JSON.stringify(now, null, 2)}\n`);
}

try {
  await main();
  await stop(0);
} catch (error) {
  console.error(error);
  await stop(1);
}
