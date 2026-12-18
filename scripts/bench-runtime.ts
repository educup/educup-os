/** Linux only. Run through bench-runtime.sh with a fresh database for each sample. */

import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

const D = process.argv[4];
if (!D || !/^postgres:\/\/postgres:[a-f0-9]{48}@127\.0\.0\.1:\d+\/bench$/.test(process.env.DATABASE_URL ?? ""))
  throw Error("Use scripts/bench-runtime.sh");
const key = randomBytes(32).toString("hex");
const base = `http://127.0.0.1:${Number(process.env.PORT)}`;
const mode = process.argv[2];
const N = Number(process.argv[3] || 12);
const api = async (path: string, json?: unknown) => {
  const r = await fetch(base + path, {
    method: json ? "POST" : "GET",
    headers: { origin: base, cookie, "content-type": "application/json" },
    body: json ? JSON.stringify(json) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  for (const v of r.headers.getSetCookie()) cookie += (cookie ? "; " : "") + v.split(";")[0];
  if (!r.ok) throw Error(`${path} ${r.status} ${(await r.text()).slice(0, 160)}`);
  return r.json() as Promise<{ token: string; organization: { id: string }; generalChannelId: string }>;
};
let cookie = "";
const t = performance.now();
const log = Bun.file(`${D}/${mode}.log`);
const p = Bun.spawn(
  mode === "aot" ? [`${D}/server`] : [mode === "stable" ? "bun" : `${D}/bun`, "apps/server/src/main.ts"],
  {
    env: {
      PATH: process.env.PATH,
      HOME: D,
      PORT: process.env.PORT,
      PUBLIC_URL: base,
      DATABASE_URL: process.env.DATABASE_URL,
      AGENTES_SECRET: process.env.AGENTES_SECRET,
      FILES_DIR: process.env.FILES_DIR,
      DO_NOT_TRACK: "1",
      BUN_ENABLE_CRASH_REPORTING: "0",
      HOST: "127.0.0.1",
      OWNER_KEY_SHA256: createHash("sha256").update(key).digest("hex"),
      NODE_ENV: "production",
      TELEMETRY: "off",
    },
    stdout: log,
    stderr: "inherit",
  },
);
try {
  while (
    !(await fetch(`${base}/api/health`).then(
      (r) => r.ok,
      () => false,
    ))
  ) {
    if (p.exitCode !== null || performance.now() - t > 16000) throw Error("boot");
    await Bun.sleep(10);
  }
  const boot = Math.round(performance.now() - t);
  const { token } = await api("/api/auth/owner-key", { key, name: "Test Owner", email: "owner@example.com" });
  await api("/api/auth/sign-in/one-time-token", { token });
  const {
    organization: { id },
    generalChannelId: cid,
  } = await api("/api/app/organizations", { name: "Synthetic workspace", finished: true });
  const org = `/api/app/organizations/${id}`;
  const msg = `${org}/channels/${cid}/messages`;
  const agents = await Promise.all(
    ["Ada", "Atlas", "Luna"].map((name) =>
      api(`${org}/agents`, { name, handle: name.toLowerCase(), monthlyBudgetUsd: 50 }),
    ),
  );
  const socket = new WebSocket(`${base.replace("http", "ws")}/api/ws?orgId=${id}`, {
    headers: { origin: base, cookie },
  } as unknown as string[]);
  await new Promise((ok, no) => {
    socket.onopen = ok;
    socket.onerror = no;
    setTimeout(() => no(Error("socket")), 4000).unref();
  });
  const ping = () =>
    new Promise((ok, no) => {
      const timer = setTimeout(() => no(Error("ping")), 4000);
      socket.onmessage = (e) => {
        if (JSON.parse(e.data).type === "pong") {
          clearTimeout(timer);
          ok(true);
        }
      };
      socket.send('{"type":"ping"}');
    });
  const cpu = () =>
    readFileSync(`/proc/${p.pid}/stat`, "utf8")
      .split(" ")
      .slice(13, 15)
      .reduce((n, v) => n + Number(v), 0);
  const rss = () =>
    Math.round(Number(readFileSync(`/proc/${p.pid}/status`, "utf8").match(/VmRSS:\s*(\d+)/)?.[1]) / 1024);
  const samples: Record<string, number[]> = {};
  let errors = 0;
  const round = async (i: number) => {
    const actions = {
      post: () => api(msg, { body: `Synthetic shipping report ${i}` }),
      read: () => api(msg),
      inbox: () => api(`${org}/notifications`),
      search: () => api(`${org}/search?q=shipping`),
      ws: ping,
      agents: () => api(`${org}/agents`),
    };
    await Promise.all(
      Object.entries(actions).map(async ([k, f]) => {
        const start = performance.now();
        try {
          await f();
          if (i >= 0) {
            samples[k] ??= [];
            samples[k].push(performance.now() - start);
          }
        } catch (e) {
          errors++;
          if (errors === 1) console.error(String(e));
          if (i < 0) throw e;
        }
      }),
    );
  };
  for (let i = -5; i < 0; i++) await round(i);
  const start = performance.now(),
    c0 = cpu(),
    mem = rss();
  for (let i = 0; i < N; i++) {
    await round(i);
    if (process.argv[5]) await Bun.sleep(Number(process.argv[5]));
  }
  const elapsed = performance.now() - start;
  console.log(
    JSON.stringify({
      mode,
      boot,
      mem,
      rss: rss(),
      cpu: cpu() - c0,
      ms: elapsed,
      errors,
      posts: samples.post?.length,
      agents: agents.length,
      samples,
    }),
  );
  if (errors) process.exitCode = 1;
  socket.close();
  await Bun.sleep(750);
} finally {
  p.kill("SIGTERM");
  await p.exited;
}
