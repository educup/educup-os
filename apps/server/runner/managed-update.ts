import { spawn } from "node:child_process";
import { createHash, randomUUID, verify } from "node:crypto";
import type { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RUNNER_RELEASE, type RUNNER_STATES, RUNNER_TARGETS } from "@agenteschat/adapters/machine-protocol";
import type { RunnerConfig } from "./config";
import { runtimeName, thisRunner } from "./launch";

declare const AGENTES_AOT: boolean;
const build = typeof AGENTES_AOT !== "undefined" && AGENTES_AOT ? "AOT" : "JIT";
const target = `${process.platform}-${process.arch}`;
const key = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAc85xBTVGp6tB0ID1XfLbdF7JWYzBpokxyjaE/m2v310=
-----END PUBLIC KEY-----`;
const release = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
export const RESTART = 87;
type State = (typeof RUNNER_STATES)[number];
type Offer = { version: string; id: string };
const dir = (home: string) => join(home, "runner-releases");
function read(file: string) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}
function put(file: string, value: string | Uint8Array) {
  const tmp = `${file}.${randomUUID()}`;
  try {
    writeFileSync(tmp, value, { mode: 0o700, flag: "wx" });
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}
export function verifyRelease(version: string, platform: string, data: Uint8Array, sig: Uint8Array, publicKey = key) {
  const digest = createHash("sha256").update(data).digest("hex");
  verifyReleaseDigest(version, platform, digest, sig, publicKey);
}
export function verifyReleaseDigest(
  version: string,
  platform: string,
  digest: string,
  sig: Uint8Array,
  publicKey = key,
) {
  if (
    !release.test(version) ||
    !/^[a-f0-9]{64}$/.test(digest) ||
    sig.length !== 64 ||
    !verify(null, Buffer.from(["educup-runner", version, platform, digest].join("\n")), publicKey, sig)
  )
    throw Error("Invalid runner signature");
}
function executable(root: string, v: string) {
  if (!release.test(v)) throw Error("Invalid runner version");
  return join(root, `${v}-${target}${process.platform === "win32" ? ".exe" : ""}`);
}
async function download(url: string, max: number) {
  const res = await fetch(url, { signal: AbortSignal.timeout(180000) });
  if (!res.ok || !res.body || Number(res.headers.get("content-length")) > max) throw Error("Runner asset unavailable");
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw Error("Runner asset too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
async function stage(root: string, v: string) {
  const base = `https://github.com/educup/educup-os/releases/download/runner-v${v}/runner-${target}`;
  const sig = await download(`${base}.sig`, 64);
  const data = await download(base, 256 * 1024 * 1024);
  verifyRelease(v, target, data, sig);
  const file = executable(root, v);
  put(file, data);
  put(`${file}.sig`, sig);
}
/** A manual CLI request still uses the signed, per-platform artifact and the supervisor's welcome/rollback gate. */
export async function requestUpgrade(home: string, version: string) {
  if (typeof version !== "string" || !release.test(version)) throw new Error("Invalid computer version.");
  const root = dir(home);
  const active = read(join(root, "active"));
  const current = newer(active, RUNNER_RELEASE, true) ? active : RUNNER_RELEASE;
  if (!newer(version, current, true)) return false;
  mkdirSync(root, { recursive: true, mode: 0o700 });
  await stage(root, version);
  put(join(root, "manual"), version);
  return true;
}

export function newer(v: string, current: string, compiled: boolean) {
  if (!release.test(v)) return false;
  const diff = v.localeCompare(current, "en", { numeric: true });
  return diff > 0 || (!compiled && v === current);
}
export function personal(config: RunnerConfig) {
  return (
    !config.managedBy &&
    config.mode !== "system" &&
    process.getuid?.() !== 0 &&
    RUNNER_TARGETS.some((t) => t === target)
  );
}

// A service keeps its original launcher. Only a welcomed, verified child becomes the new default.
export async function supervise(home: string, worker: "start" | "computer-worker" = "start") {
  const root = dir(home);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const active = join(root, "active");
  const pending = join(root, "pending");
  let trial = false;
  let stopping = false;
  let child: ReturnType<typeof spawn> | undefined;
  const stop = () => {
    stopping = true;
    child?.kill();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    while (!stopping) {
      const v = read(trial ? pending : active);
      let cmd = thisRunner();
      const nonce = randomUUID();
      const ready = join(root, nonce);
      let healthy = false;
      let code = 1;
      try {
        if (v && newer(v, RUNNER_RELEASE, false)) {
          const path = executable(root, v);
          verifyRelease(v, target, readFileSync(path), readFileSync(`${path}.sig`));
          cmd = [path];
        } else if (trial) throw Error("Invalid candidate");
        if (!cmd[0]) throw new Error("Missing computer program");
        child = spawn(cmd[0], [...cmd.slice(1), worker], {
          stdio: "inherit",
          env: { ...process.env, AGENTES_RUNNER_HOME: home, AGENTES_UPDATE_CHILD: nonce },
        });
        const proc = child;
        let timer: ReturnType<typeof setInterval> | undefined;
        const deadline = Date.now() + 60000;
        if (trial)
          timer = setInterval(() => {
            if (healthy || stopping) return;
            if (read(ready) === v) {
              try {
                put(active, v);
                healthy = true;
              } catch {
                proc.kill();
              }
            } else if (Date.now() > deadline + 5000) proc.kill("SIGKILL");
            else if (Date.now() > deadline) proc.kill();
          }, 250);
        code = await new Promise<number>((resolve) => {
          const events = proc as unknown as EventEmitter;
          events.once("error", () => resolve(1));
          events.once("exit", (n: number | null) => resolve(n ?? 1));
        });
        clearInterval(timer);
        child = undefined;
      } catch {
        if (!trial) {
          rmSync(active, { force: true });
          continue;
        }
      } finally {
        rmSync(ready, { force: true });
      }
      if (stopping) return 0;
      if (trial && !healthy) {
        put(join(root, "failure"), "rolledBack");
        trial = false;
        continue;
      }
      if (code !== RESTART) return code;
      trial = true;
    }
    return 0;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

export function updateMonitor(
  home: string,
  config: RunnerConfig,
  nonce: string | undefined,
  idle: () => boolean,
  restart: () => void,
) {
  const root = dir(home);
  const capable = !!nonce && personal(config);
  const failure = join(root, "failure");
  const attempt = join(root, "attempt");
  let state: State = "idle";
  let stopped = false;
  let busy = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const report = async (): Promise<Offer | null> => {
    const res = await fetch(`${config.server.replace(/\/+$/, "")}/api/machines/runner-update`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
      body: JSON.stringify({ version: RUNNER_RELEASE, runtime: runtimeName(), build, capable, state }),
    });
    if (!res.ok) throw Error("Report unavailable");
    const { update } = (await res.json()) as { update?: Offer };
    return update &&
      typeof update.id === "string" &&
      /^(auto|[a-f0-9]{32})$/.test(update.id) &&
      typeof update.version === "string" &&
      newer(update.version, RUNNER_RELEASE, build === "AOT")
      ? update
      : null;
  };
  async function poll() {
    if (busy || stopped) return;
    busy = true;
    try {
      const manual = join(root, "manual");
      const version = capable ? read(manual) : "";
      if (version && newer(version, RUNNER_RELEASE, true)) {
        if (!idle()) {
          state = "waiting";
          return;
        }
        const file = executable(root, version);
        verifyRelease(version, target, readFileSync(file), readFileSync(file + ".sig"));
        if (stopped || !idle()) return;
        put(join(root, "pending"), version);
        rmSync(manual, { force: true });
        restart();
        return;
      }
      const offer = await report();
      if (!capable || stopped) return;
      if (!offer) {
        state = "idle";
        return;
      }
      const id = `${offer.version}-${offer.id}`;
      if (read(attempt) === id) {
        state = read(failure) === "rolledBack" ? "rolledBack" : "failed";
        return;
      }
      if (!idle()) {
        state = "waiting";
        return;
      }
      state = "downloading";
      const check = await report();
      if (check?.id !== offer.id || check.version !== offer.version || stopped || !idle()) {
        state = "waiting";
        return;
      }
      try {
        await stage(root, offer.version);
      } catch {
        put(attempt, id);
        put(failure, "failed");
        state = "failed";
        return;
      }
      const confirmed = await report();
      if (stopped || confirmed?.id !== offer.id || confirmed.version !== offer.version || !idle()) {
        state = "waiting";
        return;
      }
      put(attempt, id);
      put(failure, "failed");
      put(join(root, "pending"), offer.version);
      restart();
    } finally {
      busy = false;
    }
  }
  const tick = () =>
    void poll().catch(() => {
      state = "idle";
    });
  return {
    welcome() {
      if (stopped || timer) return;
      if (capable && nonce && /^[a-f0-9-]{36}$/.test(nonce)) put(join(root, nonce), RUNNER_RELEASE);
      tick();
      timer = setInterval(tick, 30000);
      timer.unref();
    },
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
