/**
 * The built web app in headless Chrome, signed in as the owner of a seeded folder (apps/server/scripts/perf/seed.ts),
 * for the benches that stay on one page (`ui-bench-session.ts`). The folder is copied first, so every run starts from
 * the same data.
 */
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { measure } from "../apps/server/scripts/perf/measured";
import { findChrome, launch } from "./geometry/check";

const ROOT = resolve(import.meta.dir, "..");

export interface AppOptions {
  seeded: string;
  /** The build served; `apps/web/dist` without it. */
  dist?: string;
  /** How many times slower the page's processor is. */
  cpu: number;
  /** Runs in every page before the app. */
  before: string;
}

export async function openApp({ seeded, dist = join(ROOT, "apps/web/dist"), cpu, before }: AppOptions) {
  if (!existsSync(join(dist, "index.html"))) throw new Error(`no build in ${dist}: bun run --cwd apps/web build`);
  const work = mkdtempSync(join(os.tmpdir(), "ui-bench-"));
  const data = join(work, "data");
  cpSync(seeded, data, { recursive: true });
  measure(data);
  const base = /^PUBLIC_URL=(.*)$/m.exec(readFileSync(join(data, ".env"), "utf8"))?.[1] ?? "http://127.0.0.1:4310";
  const seed = JSON.parse(readFileSync(join(data, "seed.json"), "utf8")) as Record<string, string>;
  const server = Bun.spawn(
    [process.execPath, "--no-env-file", join(ROOT, "apps/server/src/native.ts"), "--until-stdin-ends", "--data", data],
    {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        LOG_LEVEL: "error",
        // Its database holds its one thread while it works: slow then, never turned away.
        LOAD_SHED_EVENT_LOOP_MS: "0",
        LOAD_SHED_DB_WAIT_MS: "0",
        WEB_DIR: resolve(dist),
      },
      stdin: "pipe",
      stdout: "ignore",
      stderr: "inherit",
    },
  );
  let browser: Awaited<ReturnType<typeof launch>> | undefined;
  const stop = async (code: number): Promise<never> => {
    browser?.close(9);
    server.stdin.end();
    await Promise.race([server.exited, Bun.sleep(15_000).then(() => server.kill("SIGKILL"))]);
    rmSync(work, { recursive: true, force: true });
    process.exit(code);
  };
  process.on("SIGTERM", () => void stop(143));
  process.on("SIGINT", () => void stop(130));
  try {
    for (let i = 0; ; i++) {
      if (server.exitCode !== null || i > 360) throw new Error("the server didn't start");
      if (
        await fetch(`${base}/api/health`).then(
          (r) => r.ok,
          () => false,
        )
      )
        break;
      await Bun.sleep(500);
    }

    /** Someone's calls to the API: what they answer, waiting out a "slow down". */
    const person = () => {
      const jar = new Map<string, string>();
      // biome-ignore lint/suspicious/noExplicitAny: each caller knows its answer.
      const call = async (path: string, json?: object, method = json ? "POST" : "GET"): Promise<any> => {
        for (let tries = 0; ; tries++) {
          const res = await fetch(base + path, {
            method,
            headers: {
              origin: base,
              cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
              ...(json ? { "content-type": "application/json" } : {}),
            },
            body: json && JSON.stringify(json),
          });
          for (const set of res.headers.getSetCookie()) {
            const [pair = ""] = set.split(";");
            jar.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1));
          }
          if ((res.status === 429 || res.status === 503) && tries < 30) {
            await Bun.sleep(1000 * Math.max(1, Number(res.headers.get("retry-after") ?? 1)));
            continue;
          }
          const text = await res.text();
          if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 300)}`);
          return text ? JSON.parse(text) : null;
        }
      };
      return Object.assign(call, { jar });
    };
    const owner = person();
    const key = readFileSync(join(data, "owner-key"), "utf8").trim();
    const { token } = await owner("/api/auth/owner-key", { key, name: "Ana Souza", email: "ana@example.com" });
    await owner("/api/auth/sign-in/one-time-token", { token });

    browser = await launch(findChrome(), join(work, "chrome"), false, true);
    const { send, on } = browser;
    const { targetId } = await send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    const cdp = <T = Record<string, never>>(method: string, params: object = {}) => send<T>(method, params, sessionId);
    for (const domain of ["Page", "Runtime"]) await cdp(`${domain}.enable`);
    // Counted, never kept: DevTools otherwise holds each answer in the page's own process.
    await cdp("Network.enable", { maxTotalBufferSize: 0, maxResourceBufferSize: 0 });
    await cdp("Network.setCookies", {
      cookies: [...owner.jar].map(([name, value]) => ({ name, value, url: base })),
    });
    await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp("Emulation.setCPUThrottlingRate", { rate: cpu });
    await cdp("Page.addScriptToEvaluateOnNewDocument", { source: before });

    const run = async <T>(expression: string): Promise<T> => {
      const r = await cdp<{ result: { value: T }; exceptionDetails?: { exception?: { description?: string } } }>(
        "Runtime.evaluate",
        { expression, awaitPromise: true, returnByValue: true },
      );
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "evaluate failed");
      return r.result.value;
    };
    /** `done` (an expression) true, and that frame drawn: how long since `at`, on the page's clock. */
    const until = (done: string, at = "performance.now()", limit = 60_000) =>
      run<number>(`new Promise((ok, fail) => {
        const at = ${at};
        const look = () => {
          if (${done}) return requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => ok(performance.now() - at); c.port2.postMessage(0); });
          if (performance.now() - at > ${limit}) return fail(new Error("never: " + ${JSON.stringify(done)}));
          requestAnimationFrame(look);
        };
        look();
      })`);
    const open = async (path: string, done: string) => {
      await cdp("Page.navigate", { url: base + path });
      await Bun.sleep(50);
      return until(done, "0");
    };
    return { base, seed, owner, person, cdp, on, run, until, open, sessionId, stop };
  } catch (error) {
    console.error(error);
    return stop(1);
  }
}
