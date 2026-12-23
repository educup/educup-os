/**
 * What a write costs with 20 people connected, on the busy workspace of `seed.ts`: the server runs as in production
 * (one process, its workers inside) on a copy of the seeded data, 20 signed-in people hold a WebSocket each and
 * subscribe to ten channels, and each case says, per operation:
 *
 *   first, last   from the request to the event at the first and at the last person who gets it (median and p95)
 *   CPU           the server process's own processor time (user + system; with PGlite the database's too)
 *   queries       statements the database ran, BEGIN, COMMIT and NOTIFY included (PostgreSQL only)
 *   DB            the time PostgreSQL spent planning and running them
 *   sent          bytes of every WebSocket frame, all people together
 *
 * CPU, queries and DB of a case include the jobs it queued, waited for after its last operation, and leave out what
 * the server spends at rest in as long (measured first, by the `rest` case).
 *
 *   bun apps/server/scripts/perf/live-bench.ts <data folder> [--postgres <url>] [--only message,thread] [--rest 60]
 *     [--top 10] [--json <file>] [--profile <folder>]
 *
 * `<data folder>` is `seed.ts`'s. Alone, it is copied and the server runs on the built-in database. With `--postgres`,
 * the URL names a database that holds the folder's data; a copy of it is made for the run (CREATE DATABASE ...
 * TEMPLATE) and dropped after it. Queries need pg_stat_statements loaded, and planning its track_planning on. To make
 * that database:
 *
 *   docker run -d --name bench-pg -e POSTGRES_PASSWORD=bench -e POSTGRES_DB=bench -p 127.0.0.1:55432:5432 \
 *     pgvector/pgvector:pg18 -c shared_preload_libraries=pg_stat_statements \
 *     -c pg_stat_statements.track_planning=on
 *   bun apps/server/src/native.ts db dump --data <data folder> --out dump.sql
 *   docker exec -i bench-pg psql -q -U postgres -d bench < dump.sql
 *
 * `--profile` keeps the server's CPU profile of the whole run there (`.cpuprofile`, for Chrome's DevTools or speedscope).
 *
 * Linux only: the server's processor time comes from /proc.
 */
import { createHmac } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { and, createDatabase, type DatabaseHandle, eq, pgliteUrl, rowsOf, schema, sql } from "@agenteschat/db";
import { deriveSecret, percentile } from "@agenteschat/engine";
import { gatherStatistics } from "./statistics";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    postgres: { type: "string" },
    only: { type: "string" },
    rest: { type: "string", default: "60" },
    top: { type: "string", default: "0" },
    json: { type: "string" },
    profile: { type: "string" },
  },
});
const [seeded] = positionals;
if (!seeded) {
  console.error("usage: bun apps/server/scripts/perf/live-bench.ts <data folder> [--postgres <url>] [--only …]");
  process.exit(2);
}

const PORT = 4391;
const MODEL_PORT = 4392;
const BASE = `http://127.0.0.1:${PORT}`;
const PEOPLE = 20;
const CHANNELS = 10;
/** How long the jobs of a case's last operation get before its cost is read. */
const SETTLE_MS = 2_500;
/** An event that hasn't reached everyone by then never will. */
const LOST_MS = 15_000;
const ANSWER_WORDS = 2_000;
/** Agents at work at the same time, the calls each makes and the words it then writes (`agents`). */
const WORKING = 5;
const CALLS = ["search_wiki", "search_context", "search_wiki", "search_context"];
const WORKING_WORDS = 150;

const { orgId, channelId: generalId } = JSON.parse(readFileSync(join(seeded, "seed.json"), "utf8")) as {
  orgId: string;
  channelId: string;
};
const secret = /^AGENTES_SECRET=(.*)$/m.exec(readFileSync(join(seeded, ".env"), "utf8"))?.[1];
if (!secret) throw new Error(`${seeded}/.env has no AGENTES_SECRET`);

// ── The run's own copy of the data ──
const work = mkdtempSync(join(tmpdir(), "live-bench-"));
const copyName = `live_bench_${process.pid}`;
let databaseUrl: string;
if (values.postgres) {
  const url = new URL(values.postgres);
  await admin(url, sql.raw(`create database "${copyName}" template "${url.pathname.slice(1)}"`));
  url.pathname = `/${copyName}`;
  databaseUrl = url.href;
} else {
  cpSync(join(seeded, "db"), join(work, "db"), { recursive: true });
  gatherStatistics(work);
  databaseUrl = pgliteUrl(join(work, "db"));
}

/** One statement from the server's `postgres` database: a database can't be copied or dropped from inside it. */
async function admin(url: URL, statement: ReturnType<typeof sql.raw>) {
  const at = new URL(url);
  at.pathname = "/postgres";
  const handle = createDatabase({ url: at.href, poolMax: 1 });
  try {
    await handle.db.execute(statement);
  } finally {
    await handle.close();
  }
}

// ── Twenty people, each signed in, all in the same ten channels ──
interface Reader {
  id: string;
  cookie: string;
}
const people: Reader[] = [];
let channelIds: string[] = [];
{
  const { db, close } = createDatabase({ url: databaseUrl, poolMax: 1 });
  const members = await db
    .select({ id: schema.organizationMembers.userId })
    .from(schema.organizationMembers)
    .where(eq(schema.organizationMembers.orgId, orgId))
    .orderBy(sql`(${schema.organizationMembers.role} = 'owner') desc`, schema.organizationMembers.userId);
  const ids = members.map((m) => m.id).slice(0, PEOPLE);
  for (let i = ids.length; i < PEOPLE; i++) {
    const id = `bench_more_${i}`;
    await db.insert(schema.users).values({ id, name: `Person ${i}`, email: `${id}@example.com`, emailVerified: true });
    await db.insert(schema.organizationMembers).values({ orgId, userId: id, role: "member", handle: id });
    ids.push(id);
  }
  const channels = await db
    .select({ id: schema.channels.id })
    .from(schema.channels)
    .where(
      and(
        eq(schema.channels.orgId, orgId),
        eq(schema.channels.kind, "channel"),
        eq(schema.channels.visibility, "public"),
      ),
    )
    .orderBy(schema.channels.name);
  channelIds = [generalId, ...channels.map((c) => c.id).filter((id) => id !== generalId)].slice(0, CHANNELS);
  await db
    .insert(schema.channelMembers)
    .values(channelIds.flatMap((channelId) => ids.map((userId) => ({ orgId, channelId, userId }))))
    .onConflictDoNothing();
  const key = deriveSecret(secret, "sessions");
  for (const userId of ids) {
    const token = crypto.randomUUID().replaceAll("-", "");
    await db
      .insert(schema.sessions)
      .values({ id: crypto.randomUUID(), token, userId, expiresAt: new Date(Date.now() + 86_400_000) });
    // As Better Auth signs its session cookie.
    const signature = createHmac("sha256", key).update(token).digest("base64");
    people.push({ id: userId, cookie: `better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}` });
  }
  await close();
}

// ── A model that writes 2,000 words, a word at a time ──
let modelDone = 0;
/** When the model said each thing of an agent at work: its calls in order, then its last word. By the ask's own mark. */
const saidAt = new Map<string, number[]>();
const model = Bun.serve({
  hostname: "127.0.0.1",
  port: MODEL_PORT,
  idleTimeout: 120,
  async fetch(req) {
    if (!req.url.endsWith("/chat/completions")) return Response.json({ data: [{ id: "bench" }] });
    const asked = await req.text();
    const working = asked.includes('"search_wiki"') ? asked.match(/agents-at-work-[0-9]+-[0-9]+/g)?.at(-1) : undefined;
    if (working) return workingTurn(working);
    // Only the turn that has the bench's own words writes the long answer: tests of the key and side calls end at once.
    const words = asked.includes("two thousand words") ? ANSWER_WORDS : 1;
    const line = (delta: object, finish: string | null = null) =>
      `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "bench", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    return new Response(
      new ReadableStream({
        async start(out) {
          const text = new TextEncoder();
          for (let i = 0; i < words; i++) {
            out.enqueue(text.encode(line({ content: `${i % 40 === 39 ? "\n\n" : ""}word${i % 97} ` })));
            // About 500 words a second.
            if (i % 5 === 4) await Bun.sleep(10);
          }
          out.enqueue(text.encode(line({}, "stop")));
          const usage = { prompt_tokens: 1000, completion_tokens: words, total_tokens: 1000 + words };
          out.enqueue(
            text.encode(
              `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "bench", choices: [], usage })}\n\ndata: [DONE]\n\n`,
            ),
          );
          if (words > 1) modelDone = performance.now();
          out.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  },
});

/** One turn of an agent at work: a few words and its next call, or, with its calls made, the answer. */
function workingTurn(mark: string) {
  const said = saidAt.get(mark) ?? [];
  saidAt.set(mark, said);
  const call = CALLS[said.length];
  const text = new TextEncoder();
  const chunk = (choices: object[], usage?: object) =>
    text.encode(
      `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "bench", choices, ...(usage ? { usage } : {}) })}\n\n`,
    );
  const words = call ? 12 : WORKING_WORDS;
  return new Response(
    new ReadableStream({
      async start(out) {
        for (let i = 0; i < words; i++) {
          out.enqueue(chunk([{ index: 0, delta: { content: `word${i % 97} ` }, finish_reason: null }]));
          if (i % 5 === 4) await Bun.sleep(10);
        }
        if (call) {
          const input = JSON.stringify({ query: `plan ${said.length}` });
          const tool = { index: 0, id: `call_${mark}_${said.length}`, type: "function" };
          out.enqueue(
            chunk([
              {
                index: 0,
                delta: { tool_calls: [{ ...tool, function: { name: call, arguments: input } }] },
                finish_reason: null,
              },
            ]),
          );
        }
        out.enqueue(chunk([{ index: 0, delta: {}, finish_reason: call ? "tool_calls" : "stop" }]));
        out.enqueue(chunk([], { prompt_tokens: 1000, completion_tokens: words, total_tokens: 1000 + words }));
        said.push(performance.now());
        out.enqueue(text.encode("data: [DONE]\n\n"));
        out.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

// ── The server ──
const profiling = values.profile ? ["--cpu-prof", "--cpu-prof-dir", resolve(values.profile)] : [];
const entry = resolve(import.meta.dir, "../../src/main.ts");
const server = Bun.spawn([process.execPath, ...profiling, "--no-env-file", entry], {
  env: {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    NODE_ENV: "production",
    // As the image sets it.
    EXPLICIT_CHANNEL_ADDRESS: "true",
    DATABASE_URL: databaseUrl,
    AGENTES_SECRET: secret,
    PUBLIC_URL: BASE,
    HOST: "127.0.0.1",
    PORT: String(PORT),
    FILES_DIR: join(resolve(seeded), "files"),
    WEB_DIR: join(work, "no-web"),
    TELEMETRY: "off",
    WEB_PUSH: "off",
    PUSH_SENDER: "off",
    LOG_LEVEL: "warn",
  },
  stdout: "inherit",
  stderr: "inherit",
});

/** The server's processor time so far, in ms (`/proc/<pid>/stat`: utime and stime, in 1/100 s). */
function cpuMs() {
  const stat = readFileSync(`/proc/${server.pid}/stat`, "utf8");
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return (Number(fields[11]) + Number(fields[12])) * 10;
}

// ── What the database ran, by statement ──
let watcher: DatabaseHandle | null = null;
type Statements = Map<string, { calls: number; ms: number; text: string }>;
async function statements(): Promise<Statements> {
  if (!watcher) return new Map();
  const rows = rowsOf<{ id: string; calls: string; ms: number; text: string }>(
    await watcher.db.execute(sql`select s.queryid::text as id, sum(s.calls)::text as calls,
        sum(s.total_exec_time + s.total_plan_time)::float8 as ms, min(s.query) as text
      from pg_stat_statements s join pg_database d on d.oid = s.dbid
      where d.datname = current_database() and s.toplevel and s.query not like '%pg_stat_statements%'
      group by s.queryid`),
  );
  return new Map(rows.map((r) => [r.id, { calls: Number(r.calls), ms: r.ms, text: r.text }]));
}

/** Requests as one person; a rate limit fails the bench, since waiting it out would be measured. */
async function api(person: Reader, method: string, path: string, json?: unknown) {
  const res = await fetch(`${BASE}/api/app/organizations/${orgId}${path}`, {
    method,
    headers: {
      origin: BASE,
      cookie: person.cookie,
      ...(json === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(json === undefined ? {} : { body: JSON.stringify(json) }),
  });
  const text = await res.text();
  if (res.status >= 400) throw new Error(`${method} ${path}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

// ── Twenty sockets ──
interface Frame {
  type: string;
  channelId?: string;
  scope?: string;
  // biome-ignore lint/suspicious/noExplicitAny: an event of any kind, read by the case that waits for it.
  event?: any;
}
const sockets: WebSocket[] = [];
let sentBytes = 0;
let sentFrames = 0;
/** Told of every frame, with the person who got it and when. */
const listeners = new Set<(person: number, frame: Frame, at: number) => void>();

async function connect(index: number, person: Reader) {
  const socket = new WebSocket(`${BASE.replace("http", "ws")}/api/ws?orgId=${orgId}&tab=bench${index}`, {
    headers: { cookie: person.cookie, origin: BASE },
  } as unknown as string[]);
  const ready = Promise.withResolvers<void>();
  const subscribed = Promise.withResolvers<void>();
  let left = channelIds.length;
  socket.onclose = (e) => ready.reject(new Error(`socket ${index} closed: ${e.code} ${e.reason}`));
  socket.onmessage = (e) => {
    const at = performance.now();
    const text = String(e.data);
    sentBytes += Buffer.byteLength(text);
    sentFrames++;
    const frame = JSON.parse(text) as Frame;
    if (frame.type === "ready") ready.resolve();
    if (frame.type === "subscribed" && --left === 0) subscribed.resolve();
    for (const listener of listeners) listener(index, frame, at);
  };
  await ready.promise;
  for (const channelId of channelIds) socket.send(JSON.stringify({ type: "subscribe", channelId }));
  await subscribed.promise;
  socket.onclose = null;
  sockets.push(socket);
}

/** Resolves with when each of `who` got a frame `match` takes, first and last; rejects when one never does. */
function arrival(who: ReadonlySet<number>, match: (frame: Frame, person: number) => boolean) {
  const seen = new Map<number, number>();
  const done = Promise.withResolvers<{ first: number; last: number }>();
  const timer = setTimeout(() => {
    listeners.delete(listener);
    done.reject(new Error(`the event reached ${seen.size} of ${who.size} people in ${LOST_MS} ms`));
  }, LOST_MS);
  const listener = (person: number, frame: Frame, at: number) => {
    if (!who.has(person) || seen.has(person) || !match(frame, person)) return;
    seen.set(person, at);
    if (seen.size < who.size) return;
    clearTimeout(timer);
    listeners.delete(listener);
    const times = [...seen.values()];
    done.resolve({ first: Math.min(...times), last: Math.max(...times) });
  };
  listeners.add(listener);
  return done.promise;
}

const everyone = new Set(people.map((_, i) => i));
const at = (i: number) => people[i % people.length] as Reader;

// ── The cases ──
interface Result {
  name: string;
  ops: number;
  firstMs: number[];
  lastMs: number[];
  cpuMs: number;
  queries: number;
  dbMs: number;
  bytes: number;
  frames: number;
  top: { calls: number; ms: number; text: string }[];
}
const results: Result[] = [];
/** What the server spends at rest, per ms. */
let rest = { cpu: 0, queries: 0, db: 0 };

type Times = { firstMs: number[]; lastMs: number[] };
async function measure(name: string, ops: number, run: (times: Times) => Promise<void>, settleMs = SETTLE_MS) {
  const times: Times = { firstMs: [], lastMs: [] };
  const before = await statements();
  const [cpu, bytes, frames, started] = [cpuMs(), sentBytes, sentFrames, performance.now()];
  await run(times);
  await Bun.sleep(settleMs);
  const [cpuAfter, elapsed] = [cpuMs(), performance.now() - started];
  const after = await statements();
  const top = [...after]
    .map(([id, s]) => {
      const b = before.get(id);
      return { calls: s.calls - (b?.calls ?? 0), ms: s.ms - (b?.ms ?? 0), text: s.text };
    })
    .filter((s) => s.calls > 0);
  const net = (spent: number, perMs: number) => Math.max(0, spent - perMs * elapsed);
  const result: Result = {
    name,
    ops,
    ...times,
    cpuMs: net(cpuAfter - cpu, rest.cpu),
    queries: net(
      top.reduce((n, s) => n + s.calls, 0),
      rest.queries,
    ),
    dbMs: net(
      top.reduce((n, s) => n + s.ms, 0),
      rest.db,
    ),
    bytes: sentBytes - bytes,
    frames: sentFrames - frames,
    top: top.sort((a, b) => b.calls - a.calls),
  };
  results.push(result);
  return { result, elapsed };
}

/** `ops` operations one after another: each waited for at everyone in `who`, from its own request. */
const each =
  (ops: number, op: (i: number) => { who: ReadonlySet<number>; match: (f: Frame) => boolean; send: () => unknown }) =>
  async (times: Times) => {
    for (let i = 0; i < ops; i++) {
      const { who, match, send } = op(i);
      const arrived = arrival(who, match);
      const t = performance.now();
      const sent = Promise.resolve(send());
      const { first, last } = await arrived;
      times.firstMs.push(first - t);
      times.lastMs.push(last - t);
      await sent;
      await Bun.sleep(60);
    }
  };

const created = (clientId: string) => (f: Frame) =>
  f.event?.type === "message.created" && f.event.message?.meta?.clientId === clientId;

const cases: Record<string, () => Promise<unknown>> = {
  async message() {
    // A first few outside the measure: the code is compiled and the caches warm, as on a server that has been up.
    await each(10, (i) => post(i + 5, generalId, null, "warm-up"))({ firstMs: [], lastMs: [] });
    await Bun.sleep(SETTLE_MS);
    await measure(
      "message in a channel",
      30,
      each(30, (i) => post(i, generalId, null, "message")),
    );
  },
  async thread() {
    const { id: root } = await api(at(0), "POST", `/channels/${generalId}/messages`, {
      body: "A thread for the bench",
    });
    // Fifteen people are in it, so a reply has fourteen to notify.
    for (let i = 1; i < 15; i++)
      await api(at(i), "POST", `/channels/${generalId}/messages`, { body: "I'm in", threadId: root });
    await Bun.sleep(SETTLE_MS);
    await measure(
      "reply in a thread of 15 people",
      20,
      each(20, (i) => post(i % 15, generalId, root, "reply")),
    );
  },
  async burst() {
    await measure("burst: 100 messages, 10 channels", 100, async (times) => {
      const all: Promise<unknown>[] = [];
      for (let i = 0; i < 100; i++) {
        const { who, match, send } = post(i, channelIds[i % CHANNELS] as string, null, "burst");
        const t = performance.now();
        all.push(
          arrival(who, match).then(({ first, last }) => {
            times.firstMs.push(first - t);
            times.lastMs.push(last - t);
          }),
          Promise.resolve(send()),
        );
      }
      await Promise.all(all);
    });
  },
  async read() {
    await measure(
      "marking a channel read",
      40,
      each(40, (i) => {
        const channelId = channelIds[i % CHANNELS] as string;
        return {
          who: new Set([i % PEOPLE]),
          match: (f) => f.event?.type === "channel.read" && f.event.channelId === channelId,
          send: () => api(at(i), "POST", `/channels/${channelId}/read`, {}),
        };
      }),
    );
  },
  async reaction() {
    const { id: messageId } = await api(at(0), "POST", `/channels/${generalId}/messages`, { body: "React to this" });
    await Bun.sleep(1_000);
    await measure(
      "a reaction",
      19,
      each(19, (i) => ({
        who: everyone,
        match: (f) =>
          f.event?.type === "message.reactions" &&
          f.event.messageId === messageId &&
          f.event.reactions?.[0]?.count === i + 1,
        send: () => api(at(i + 1), "POST", `/messages/${messageId}/reactions`, { reaction: "🎉" }),
      })),
    );
  },
  async answer() {
    const { owner, agents } = await onTheModel(["ada"]);
    const agent = agents[0] as { id: string };
    const ask = async (times: Times) => {
      const said = arrival(
        everyone,
        (f) => f.event?.type === "message.created" && (f.event.message?.author?.id ?? "") === agent.id,
      );
      // An event without its message (too big for the pub/sub): the app reads the conversation, as the web does.
      const read = Promise.withResolvers<{ first: number; last: number }>();
      const reads = new Map<number, number>();
      const listener = (person: number, f: Frame) => {
        if (f.event?.type !== "message.created" || f.event.message || !f.event.agentRunId) return;
        void api(at(person), "GET", `/channels/${generalId}/messages?limit=50`).then(() => {
          reads.set(person, performance.now());
          if (reads.size === PEOPLE)
            read.resolve({ first: Math.min(...reads.values()), last: Math.max(...reads.values()) });
        }, read.reject);
      };
      listeners.add(listener);
      said.catch(() => {});
      await api(owner, "POST", `/channels/${generalId}/messages`, { body: "@ada write two thousand words, please" });
      const { first, last } = await Promise.race([said, read.promise]);
      listeners.delete(listener);
      times.firstMs.push(first - modelDone);
      times.lastMs.push(last - modelDone);
    };
    await ask({ firstMs: [], lastMs: [] });
    await Bun.sleep(SETTLE_MS);
    await measure("an agent's 2,000 words (from the last one)", 2, async (times) => {
      await ask(times);
      await ask(times);
    });
  },
  /**
   * Five agents asked at once, each in a channel of its own, each making its calls and then answering. Per run: its
   * statements, CPU and bytes. Two times of it: from the model's call to its line at the last person, and (a row of its
   * own) from its last word to the message at the last person.
   */
  async agents() {
    const { owner, agents } = await onTheModel(null);
    for (const [i, agent] of agents.entries())
      await api(owner, "POST", `/channels/${channelIds[i]}/members`, { agentId: agent.id });
    const steps: Times = { firstMs: [], lastMs: [] };
    const round = async (n: number, times: Times) => {
      await Promise.all(
        agents.slice(0, WORKING).map(async (agent, a) => {
          const mark = `agents-at-work-${n}-${a}`;
          const lines = CALLS.map(() => new Map<number, number>());
          const listener = (person: number, f: Frame, when: number) => {
            const id = f.event?.type === "agent.tool" && f.event.tool ? String(f.event.toolUseId) : "";
            if (id.startsWith(`call_${mark}_`)) lines[Number(id.slice(mark.length + 6))]?.set(person, when);
          };
          listeners.add(listener);
          const said = arrival(
            everyone,
            (f) => f.event?.type === "message.created" && f.event.message?.author?.id === agent.id,
          );
          await api(owner, "POST", `/channels/${channelIds[a]}/messages`, {
            body: `@${agent.handle} ${mark}: go through it, please`,
          });
          const { first, last } = await said;
          listeners.delete(listener);
          const model = saidAt.get(mark) ?? [];
          times.firstMs.push(first - (model.at(-1) ?? 0));
          times.lastMs.push(last - (model.at(-1) ?? 0));
          for (const [i, seen] of lines.entries()) {
            if (seen.size === 0) continue;
            steps.firstMs.push(Math.min(...seen.values()) - (model[i] ?? 0));
            steps.lastMs.push(Math.max(...seen.values()) - (model[i] ?? 0));
          }
        }),
      );
    };
    await round(0, { firstMs: [], lastMs: [] });
    await Bun.sleep(SETTLE_MS);
    await round(1, { firstMs: [], lastMs: [] });
    await Bun.sleep(SETTLE_MS);
    steps.firstMs.length = steps.lastMs.length = 0;
    const rounds = 4;
    await measure(`${WORKING} agents at once, per run (last word)`, WORKING * rounds, async (times) => {
      for (let n = 0; n < rounds; n++) await round(n + 2, times);
    });
    const { result } = await measure("  their calls, from the model's", 1, async () => {}, 0);
    Object.assign(result, steps);
  },
};

/** Puts agents (the named ones, or all) on the bench's own model, as their owner does. */
async function onTheModel(handles: string[] | null) {
  const owner = people[0] as Reader;
  const key = await api(owner, "POST", "/credentials", {
    provider: "custom",
    label: "Bench",
    apiKey: "",
    endpoint: { style: "openai", baseURL: `http://127.0.0.1:${MODEL_PORT}/v1`, models: [{ id: "bench" }] },
  });
  const all = (await api(owner, "GET", "/agents")).agents as { id: string; handle: string; builtin?: string | null }[];
  // Never the right hand, which answers in its own way.
  const agents = all
    .filter((a) => (handles ? handles.includes(a.handle) : !a.builtin))
    .slice(0, handles?.length ?? WORKING);
  for (const agent of agents)
    await api(owner, "PATCH", `/agents/${agent.id}`, { model: `custom:${key.id}:bench`, credentialId: key.id });
  return { owner, agents };
}

function post(i: number, channelId: string, threadId: string | null, words: string) {
  const clientId = crypto.randomUUID();
  return {
    who: everyone,
    match: created(clientId),
    send: () =>
      api(at(i), "POST", `/channels/${channelId}/messages`, { body: `${words} ${i} of the bench`, threadId, clientId }),
  };
}

// ── The report ──
const ms = (n: number) => (n >= 100 ? n.toFixed(0) : n.toFixed(1));
function print() {
  const rows = results.map((r) => [
    r.name,
    r.lastMs.length ? `${ms(percentile(r.firstMs, 0.5))}` : "",
    r.lastMs.length ? `${ms(percentile(r.lastMs, 0.5))} / ${ms(percentile(r.lastMs, 0.95))}` : "",
    ms(r.cpuMs / r.ops),
    watcher ? (r.queries / r.ops).toFixed(1) : "-",
    watcher ? ms(r.dbMs / r.ops) : "-",
    `${(r.bytes / r.ops / 1024).toFixed(1)} KB in ${(r.frames / r.ops).toFixed(0)}`,
  ]);
  const head = ["per operation", "first ms", "last ms (p50 / p95)", "CPU ms", "queries", "DB ms", "sent"];
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  for (const row of [head, ...rows]) console.log(row.map((c, i) => c.padEnd(widths[i] as number)).join("  "));
  const top = Number(values.top);
  if (top > 0)
    for (const r of results) {
      console.log(`\n${r.name}: ${top} statements run most, per operation`);
      for (const s of r.top.slice(0, top))
        console.log(
          `  ${(s.calls / r.ops).toFixed(2).padStart(7)}  ${(s.ms / r.ops).toFixed(2).padStart(7)} ms  ${s.text.replace(/\s+/g, " ").slice(0, 170)}`,
        );
    }
}

try {
  const started = Date.now();
  while (
    !(await fetch(`${BASE}/api/health`).then(
      (r) => r.ok,
      () => false,
    ))
  ) {
    if (server.exitCode !== null) throw new Error(`the server stopped (exit ${server.exitCode})`);
    if (Date.now() - started > 120_000) throw new Error("the server didn't answer within 2 minutes");
    await Bun.sleep(200);
  }
  if (values.postgres) {
    watcher = createDatabase({ url: databaseUrl, poolMax: 1 });
    await watcher.db.execute(sql`create extension if not exists pg_stat_statements`);
    await statements().catch(async (error) => {
      console.warn(`queries aren't counted: ${error}`);
      await watcher?.close();
      watcher = null;
    });
  }
  await Promise.all(people.map((person, i) => connect(i, person)));
  // What a start does at once is over.
  await Bun.sleep(5_000);
  const only = values.only?.split(",");
  const restMs = Number(values.rest) * 1000;
  if (restMs > 0) {
    const { result, elapsed } = await measure(`${values.rest} s at rest`, 1, async () => {}, restMs);
    rest = { cpu: result.cpuMs / elapsed, queries: result.queries / elapsed, db: result.dbMs / elapsed };
  }
  for (const [name, run] of Object.entries(cases)) if (!only || only.includes(name)) await run();
  print();
  if (values.json) writeFileSync(values.json, `${JSON.stringify(results, null, 2)}\n`);
} finally {
  for (const socket of sockets) socket.close();
  // The profile is written as the process ends by itself.
  server.kill(values.profile ? "SIGTERM" : "SIGKILL");
  await server.exited;
  await model.stop(true);
  await watcher?.close();
  if (values.postgres) {
    await admin(new URL(values.postgres), sql.raw(`drop database if exists "${copyName}" with (force)`));
  }
  rmSync(work, { recursive: true, force: true });
}
