/**
 * The reads the web app makes, measured on a busy workspace: for each one the median and p95 time, the statements it
 * ran, the time in the database, the server's CPU and the size of the answer (whole and gzipped, as sent). The reads
 * are the ones a browser made when the app opened, switched channel, scrolled up and opened each page; one a page
 * makes only on a click isn't here.
 *
 *   bash apps/server/scripts/perf/media.sh <media folder>
 *   bun apps/server/scripts/perf/seed.ts <seeded folder> <media folder>
 *   bun apps/server/scripts/perf/api-bench.ts <seeded folder> [--runs 15] [--only <text>] [--out <json>]
 *     [--against <json>] [--sql <file>] [--pg <postgres url>] [--load]
 *
 * It runs on a copy of the folder, with its built-in database. Production runs a PostgreSQL server, whose plans and
 * round trips differ: `--pg` names an empty database (`pgvector/pgvector:pg18`), and `--load` fills it first with the
 * folder's (needs `psql`, or `--psql "docker exec -i <container> psql -U postgres"`). A later run on the same
 * database leaves `--load` out.
 *
 * `--sql` writes every statement of one more request of each read, the slowest first. Each read is first made nine times
 * unmeasured, as on a server that has run for a while. Between two measured ones nothing waits, so what the server keeps for a few seconds is kept here too:
 * `cold` is the first request of all, with none of it.
 */
import { cpSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { BOOT_PARTS } from "../../src/routes/app/boot";
import { gatherStatistics } from "./statistics";

const { values: flags, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    runs: { type: "string", default: "15" },
    only: { type: "string" },
    out: { type: "string" },
    against: { type: "string" },
    sql: { type: "string" },
    pg: { type: "string" },
    load: { type: "boolean", default: false },
    psql: { type: "string", default: "psql" },
  },
});
const seeded = positionals[0];
if (!seeded || !existsSync(join(seeded, "seed.json"))) {
  console.error("usage: bun apps/server/scripts/perf/api-bench.ts <seeded folder> [--runs n] [--pg url [--load]]");
  process.exit(2);
}
const RUNS = Number(flags.runs);
/** Unmeasured requests of each read after its first: PostgreSQL keeps a statement's plan from its sixth run on. */
const WARM = 8;
const SRC = resolve(import.meta.dir, "../../src");

interface Cost {
  /** The first request of all, in the server. */
  cold: number;
  ms: number;
  p95: number;
  cpu: number;
  queries: number;
  db: number;
  kb: number;
  gzipKb: number;
}

const round = (n: number) => Math.round(n * 10) / 10;
const at = (list: number[], part: number) => {
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))] ?? 0;
};

const work = mkdtempSync(join(os.tmpdir(), "api-bench-"));
const data = join(work, "data");
cpSync(seeded, data, { recursive: true });
gatherStatistics(data);
const settings = Object.fromEntries(
  readFileSync(join(data, ".env"), "utf8")
    .split("\n")
    .filter((l) => l.includes("="))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);
const base = settings.PUBLIC_URL ?? "http://127.0.0.1:4310";
const seed = JSON.parse(readFileSync(join(data, "seed.json"), "utf8")) as { orgId: string; channelId: string };
const shell = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" };

if (flags.load) {
  if (!flags.pg) throw new Error("--load fills the database --pg names");
  const dump = join(work, "dump.sql");
  const native = [process.execPath, "--no-env-file", join(SRC, "native.ts")];
  const dumped = Bun.spawnSync([...native, "db", "dump", "--data", data, "--out", dump], { env: shell });
  if (dumped.exitCode !== 0) throw new Error(`the dump failed: ${dumped.stderr}`);
  const psql = flags.psql.split(" ");
  const target = flags.psql === "psql" ? [flags.pg] : ["-d", new URL(flags.pg).pathname.slice(1)];
  const load = Bun.spawnSync([...psql, "-q", "-v", "ON_ERROR_STOP=1", ...target], {
    stdin: openSync(dump, "r"),
    stdout: "ignore",
  });
  if (load.exitCode !== 0) throw new Error(`the load failed: ${load.stderr}`);
  const vacuum = Bun.spawnSync([...psql, "-q", ...target, "-c", "vacuum analyze"]);
  if (vacuum.exitCode !== 0) throw new Error(`vacuum failed: ${vacuum.stderr}`);
  rmSync(dump);
}

if (flags.sql) writeFileSync(flags.sql, "");
const trace = ["--preload", join(import.meta.dir, "api-trace.ts")];
const server = Bun.spawn(
  flags.pg
    ? [process.execPath, "--no-env-file", ...trace, join(SRC, "main.ts")]
    : [process.execPath, "--no-env-file", ...trace, join(SRC, "native.ts"), "--until-stdin-ends", "--data", data],
  {
    env: {
      ...shell,
      LOG_LEVEL: "warn",
      // Measured, never turned away: the built-in database holds the event loop while it works.
      LOAD_SHED_EVENT_LOOP_MS: "0",
      LOAD_SHED_DB_WAIT_MS: "0",
      WEB_DIR: join(work, "no-web"),
      ...(flags.sql ? { BENCH_SQL: resolve(flags.sql) } : {}),
      ...(flags.pg
        ? {
            ...settings,
            NODE_ENV: "production",
            HOST: "127.0.0.1",
            DATABASE_URL: flags.pg,
            FILES_DIR: join(data, "files"),
          }
        : {}),
    },
    stdin: "pipe",
    stdout: "ignore",
    stderr: "inherit",
  },
);

async function main() {
  for (let i = 0; ; i++) {
    if (server.exitCode !== null || i > 360) throw new Error("the server didn't start");
    if (
      await fetch(`${base}/api/health`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await Bun.sleep(250);
  }
  const post = (path: string, body: object) =>
    fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify(body),
    });
  const key = readFileSync(join(data, "owner-key"), "utf8").trim();
  const minted = await post("/api/auth/owner-key", { key, name: "Ana Souza", email: "ana@example.com" });
  const { token } = (await minted.json()) as { token: string };
  const signed = await post("/api/auth/sign-in/one-time-token", { token });
  const cookie = signed.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(base + path, { headers: { cookie, "accept-encoding": "gzip", ...headers }, decompress: false });
  const read = async (path: string, headers?: Record<string, string>) => {
    const res = await get(path, headers);
    const sent = new Uint8Array(await res.arrayBuffer());
    const whole = res.headers.get("content-encoding") === "gzip" ? Bun.gunzipSync(sent) : sent;
    if (!res.ok) throw new Error(`${path}: ${res.status} ${new TextDecoder().decode(whole)}`);
    const cost = JSON.parse(res.headers.get("x-bench") ?? "{}") as Omit<Cost, "kb" | "gzipKb"> & { cpuAll: number };
    return { ...cost, kb: whole.length / 1024, gzipKb: sent.length / 1024, whole };
  };
  const ask = async <T>(path: string) => JSON.parse(new TextDecoder().decode((await read(path)).whole)) as T;

  const org = `/api/app/organizations/${seed.orgId}`;
  const reads = await webReads(ask, org, seed.channelId);
  // The jobs a start queues get their moment first.
  await Bun.sleep(4_000);

  const results: Record<string, Cost> = {};
  let together:
    | { reads: number; cold: number; best: number; ms: number; p95: number; cpu: number; queries: number }
    | undefined;
  for (const [name, path] of reads) {
    if (flags.only && !name.includes(flags.only)) continue;
    const cold = await read(path);
    for (let i = 0; i < WARM; i++) await read(path);
    const costs: Awaited<ReturnType<typeof read>>[] = [];
    for (let i = 0; i < RUNS; i++) costs.push(await read(path));
    const of = (k: "ms" | "cpu" | "queries" | "db", part = 0.5) =>
      round(
        at(
          costs.map((c) => c[k]),
          part,
        ),
      );
    results[name] = {
      cold: round(cold.ms),
      ms: of("ms"),
      p95: of("ms", 0.95),
      cpu: round(costs.reduce((n, c) => n + c.cpu, 0) / costs.length),
      queries: of("queries"),
      db: of("db"),
      kb: round(cold.kb),
      gzipKb: round(cold.gzipKb),
    };
  }

  // What a person waits for: everything the app asks as it opens on the busiest channel, all at once as a browser does.
  const burst = reads.filter(([name]) => name.startsWith("open: ") || name.startsWith("channel: channels/busiest/"));
  if (!flags.only || "all at once".includes(flags.only)) {
    const walls: number[] = [];
    const cpus: number[] = [];
    let cpuBefore = 0;
    let cold = 0;
    let queries = 0;
    for (let i = 0; i < WARM + RUNS; i++) {
      const started = performance.now();
      const all = await Promise.all(burst.map(([, path]) => read(path)));
      const wall = performance.now() - started;
      if (i === 0) cold = wall;
      const cpuNow = Math.max(...all.map((c) => c.cpuAll));
      if (i >= WARM) {
        walls.push(wall);
        cpus.push(cpuNow - cpuBefore);
      }
      cpuBefore = cpuNow;
      queries = all.reduce((n, c) => n + c.queries, 0);
      await Bun.sleep(100);
    }
    together = {
      reads: burst.length,
      cold: round(cold),
      best: round(Math.min(...walls)),
      ms: round(at(walls, 0.5)),
      p95: round(at(walls, 0.95)),
      cpu: round(at(cpus, 0.5)),
      queries,
    };
  }

  if (flags.sql) {
    // One wait for all, past what the server keeps for a few seconds: the statements of a person coming back.
    await Bun.sleep(5_200);
    for (const [name, path] of reads)
      if (!flags.only || name.includes(flags.only)) await read(path, { "x-bench-sql": "1" });
  }

  const old = flags.against
    ? (JSON.parse(readFileSync(flags.against, "utf8")) as { results: Record<string, Cost> }).results
    : {};
  const columns = ["cold", "ms", "p95", "cpu", "queries", "db", "kb", "gzipKb"] as const;
  console.log(
    `| Read | First, ms | Median, ms | p95, ms | CPU, ms | Queries | Database, ms | KB | KB sent |\n|${" --- |".repeat(9)}`,
  );
  for (const [name, r] of Object.entries(results)) {
    const was = old[name];
    const cells = columns.map((k) => (was ? `${was[k]} → ${r[k]}` : `${r[k]}`));
    console.log(`| ${name} | ${cells.join(" | ")} |`);
  }
  const total = (k: (typeof columns)[number]) => round(Object.values(results).reduce((n, r) => n + r[k], 0));
  console.log(`| **All** | ${columns.map((k) => total(k)).join(" | ")} |`);
  if (together)
    console.log(
      `\nThe app's ${together.reads} reads as it opens, all at once: ${together.ms} ms (fastest ${together.best}, p95 ${together.p95}, the first time ${together.cold}), ${together.cpu} ms of the server's CPU, ${together.queries} queries.`,
    );
  console.log(`\n${flags.pg ? "PostgreSQL" : "Built-in PGlite"}, median of ${RUNS}, one request at a time.`);
  if (flags.out) {
    const kept = { database: flags.pg ? "postgres" : "pglite", runs: RUNS, results, together };
    writeFileSync(flags.out, `${JSON.stringify(kept, null, 2)}\n`);
  }
}

/** Every read, named by the screen that makes it first, with this workspace's ids. */
async function webReads(ask: <T>(path: string) => Promise<T>, org: string, busiest: string) {
  const { channels } = await ask<{ channels: { id: string; name: string }[] }>(`${org}/channels`);
  // An ordinary channel, the same one each time.
  const other = channels.filter((c) => c.id !== busiest).sort((a, b) => a.name.localeCompare(b.name))[0]?.id;
  type Page = { messages: { createdAt: string }[]; cards: { artifacts: { id: string }[] } };
  const page = await ask<Page>(`${org}/channels/${busiest}/messages?limit=100&include=cards`);
  const oldest = page.messages[0]?.createdAt ?? new Date().toISOString();
  const { threads } = await ask<{ threads: { id: string; replyCount: number }[] }>(
    `${org}/channels/${busiest}/threads?tab=all&limit=100`,
  );
  const longest = [...threads].sort((a, b) => b.replyCount - a.replyCount)[0]?.id;
  const { artifacts } = await ask<{ artifacts: { id: string }[] }>(`${org}/artifacts?folder=root`);
  const files = artifacts.slice(0, 40).map((a) => a.id);
  const day = (n: number) => new Date(Math.floor(Date.now() / 86_400_000 + n) * 86_400_000).toISOString();
  const calendar = (from: number, to: number) =>
    `calendar?from=${encodeURIComponent(day(from))}&to=${encodeURIComponent(day(to))}`;
  const at = (screen: string, paths: string[], base = `${org}/`) =>
    paths.map((path): [string, string] => {
      const name = (path.split("?")[0] ?? path)
        .replace(busiest, "busiest")
        .replace(other ?? "-", "one")
        .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "{id}");
      const query = path.includes("?") ? `?${path.split("?")[1]}` : "";
      return [`${screen}: ${name}${query.length > 60 ? `${query.slice(0, 40)}…` : query}`, base + path];
    });
  return [
    ...at("open", ["me", "auth-config", "models", "push/web", "speech-key"], "/api/app/"),
    ...at("open", [
      "boot",
      ...["channels", "dms", "agents", "former-agents", "members", "roles", "agent-status", "active-runs"],
      ...["approvals", "notifications/count", "unread-threads", "machines/outages", "me/sidebar/view"],
      ...["agents?personal=1", "former-agents?personal=1", "agent-groups", "ai-status", "archived-channels"],
      ...["calls/available", "computer-setup", "invitations/all", "machines", "me/sidebar", "me/sidebar/order"],
      ...["me/sidebar/tools", "notifications?filter=waiting&limit=50", "overview", "people", "settings"],
      ...["unread-tasks", "waiting", "wiki/pages"],
    ]),
    // The whole first screen in one read (ADR 0330): what the ones above and the busiest channel's below come to.
    [
      "first screen: boot",
      `${org}/boot?personal=1&channelId=${busiest}&parts=${Object.keys(BOOT_PARTS).join(",")}`,
    ] as [string, string],
    ...[busiest, other ?? busiest].flatMap((id) =>
      at("channel", [
        ...["messages?limit=20&include=cards", "messages?limit=100&include=cards", "threads?tab=all&limit=100"].map(
          (p) => `channels/${id}/${p}`,
        ),
        ...["threads?tab=archived&limit=100", "active-runs", "consultations", "follow-ups", "members", "pins"].map(
          (p) => `channels/${id}/${p}`,
        ),
        `channels/${id}/talk-asks`,
        `artifacts?channelId=${id}&limit=5&counts=0`,
      ]),
    ),
    ...at("scroll up", [`channels/${busiest}/messages?limit=100&include=cards&before=${encodeURIComponent(oldest)}`]),
    // The phone's list, with each thread's last replies.
    ...at("phone", [`channels/${busiest}/messages?limit=100&include=replies,cards`]),
    ...at("thread", [`channels/${busiest}/messages?threadId=${longest}&limit=100&include=cards`, `threads/${longest}`]),
    ...at("Home", [
      ...["connectors", "dashboards", "dashboards/home", "invitations", "issues?mine=true", "missions?status=active"],
      ...["missions?status=waiting_you&limit=50", "notifications?filter=all&limit=50", "recents", "routines"],
      calendar(0, 14),
    ]),
    ...at("Tasks", ["issues", "issue-columns", "issue-projects", "issue-sprints", "issue-views", "me/issues-view"]),
    ...at("Threads", ["threads?tab=following"]),
    ...at("Inbox", ["notifications?filter=forYou&limit=50", "data-sharing/pending"]),
    ...at("Drive", [
      "artifacts?folder=root",
      "drive-folders",
      `artifacts/${files[0]}`,
      `live/presence?ids=${files.join("%2C")}`,
    ]),
    ...at("Calendar", [calendar(-1, 6)]),
    ...at("Settings", ["message-receipts", "team-memories"]),
  ];
}

async function stop(code: number): Promise<never> {
  if (flags.pg) server.kill("SIGTERM");
  else server.stdin.end();
  await Promise.race([server.exited, Bun.sleep(10_000).then(() => server.kill("SIGKILL"))]);
  rmSync(work, { recursive: true, force: true });
  process.exit(code);
}
main().then(
  () => stop(0),
  (error) => {
    console.error(error);
    return stop(1);
  },
);
