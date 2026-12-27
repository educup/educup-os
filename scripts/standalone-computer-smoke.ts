/** Run each native candidate against disposable loopback device and agent fixtures. No browser,
 * cloud account, signing key or existing pairing. --login-service additionally uses a real local
 * user unit, LaunchAgent or logon task. That mode requires a signed-in user and cleans up in finally. */
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const source = resolve(process.argv[2] ?? "");
const service = process.argv.includes("--login-service");
const script = source.endsWith(".mjs");
const revoke = process.argv.includes("--revoke");
let removeComputer: (() => void) | undefined;
const temp = realpathSync(mkdtempSync(join(tmpdir(), "educup smoke ")));
const program = join(temp, script ? "runner.mjs" : process.platform === "win32" ? "educup-os.exe" : "educup-os");
const state = join(temp, "profile");
copyFileSync(source, program);
chmodSync(program, 0o700);
const binary = script ? [process.execPath, program, "cli"] : [program];
const env = {
  ...process.env,
  ...(service ? {} : { HOME: temp, USERPROFILE: temp }),
  EDUCUP_OS_HOME: state,
  EDUCUP_OS_CLI_UPDATES: "off",
  AGENTES_RUNNER_HOME: "",
};
const originId = randomUUID();
const machineId = randomUUID();
const token = "agm_" + randomUUID();
let authorized = false;
let welcomed = 0;
let closed = false;
let once = 0;
let denied = false;
let granted = false;
let commandExit: number | undefined;
let commandFailure: string | undefined;
function failureOf(msg: { ok: boolean; error?: { code?: unknown; message?: unknown } }) {
  if (msg.ok) return "response missing exit code";
  const code =
    typeof msg.error?.code === "string" && /^[a-z_]{1,50}$/.test(msg.error.code) ? msg.error.code : "unknown";
  // Report the failure class without including raw output, the temporary pairing, paths or host settings.
  const text = typeof msg.error?.message === "string" ? msg.error.message : "";
  const hints = text.match(
    /\b(?:EACCES|ENOENT|EISDIR|ENOTDIR|EIO|EPERM|EEXIST|EADDRINUSE|EBUSY|ECONNRESET|ERR_[A-Z_]+|path|folder|workspace|disabled|paused|worker|supervisor|exit|permission|approval|timeout|spawn|invalid|command|access|process|session|restart|interrupted|stopped|closed|read|write|mkdir|stat|rename|lock|unsupported|system|signal|denied|exception|cannot|git|sandbox|parse|serve)\b/gi,
  );
  return (code + " " + [...new Set(hints ?? [])].slice(0, 12).join(" ")).trim();
}
let workspace = "";
let installed = false;
let paired = false;
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req, srv) {
    const url = new URL(req.url);
    if (url.pathname === "/api/machines/connect" && srv.upgrade(req)) return;
    if (url.pathname === "/api/machines/device") {
      authorized = true;
      return Response.json({
        userCode: "ABCD-EFGH",
        deviceCode: originId,
        verificationUrl: url.origin + "/confirm",
        interval: 1,
        expiresIn: 90,
      });
    }
    if (
      url.pathname === "/api/machines/device/token" &&
      authorized &&
      ((await req.json()) as { deviceCode?: string }).deviceCode === originId
    ) {
      authorized = false;
      return Response.json({ token, machineId, name: "test", org: { id: originId, name: "local test" } });
    }
    if (req.headers.get("authorization") !== "Bearer " + token) return new Response(null, { status: 401 });
    if (url.pathname === "/api/machines/logout") {
      closed = true;
      return new Response(null, { status: 204 });
    }
    return Response.json({});
  },
  websocket: {
    message(ws, raw) {
      const msg = JSON.parse(raw.toString());
      if (msg.type === "hello") {
        if (msg.token !== token || msg.cliWorkspace !== workspace || msg.app || closed) {
          ws.terminate();
          return;
        }
        ws.send(JSON.stringify({ type: "welcome", machineId, name: "test", heartbeatMs: 25000 }));
        welcomed++;
        if (welcomed === 1) {
          setTimeout(() => ws.terminate(), 200);
          return;
        }
        const id = msg.exec ? "approved" : "denied";
        if ((id === "approved" && once++) || (id === "denied" && denied)) return;
        ws.send(
          JSON.stringify({
            type: "request",
            id,
            op: "exec",
            timeoutSeconds: 10,
            stream: false,
            command: "echo educup-native-ok",
            agent: { id: originId, handle: "smoke" },
          }),
        );
      } else if (msg.type === "result") {
        if (msg.id === "denied") denied = msg.ok === false;
        if (msg.id === "approved") {
          if (msg.ok === true && typeof msg.data?.exitCode === "number") commandExit = msg.data.exitCode;
          else commandFailure = failureOf(msg);
          granted = msg.ok === true && commandExit === 0 && msg.data?.stdout?.includes("educup-native-ok");
          removeComputer = () =>
            ws.send(JSON.stringify({ type: "refused", reason: "revoked", message: "Removed in test" }));
        }
      }
    },
  },
});
const cli = async (...args: string[]) => {
  const child = Bun.spawn([...binary, ...args], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe", cwd: temp });
  // Task Scheduler loads its PowerShell module in each process. On a cold login the install and
  // start commands together can take more than 40 s, even though the worker is healthy.
  const timer = setTimeout(() => child.kill(), process.platform === "win32" && service ? 135000 : 40000);
  try {
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    if (stdout.includes(token) || stderr.includes(token)) throw new Error("A command printed a credential");
    if (code !== 0) throw new Error(args[0] + " failed (" + code + "): " + stderr.slice(-380));
    return stdout;
  } finally {
    clearTimeout(timer);
  }
};
async function until(check: () => boolean, label: string) {
  for (let n = 0; n < 350; n++) {
    if (check()) return;
    await Bun.sleep(100);
  }
  throw new Error("Timeout: " + label);
}
const started = performance.now();
try {
  assert((await cli("--help")).includes("educup-os login"));
  await cli("login", "--server", "http://127.0.0.1:" + server.port, "--no-exec", "--dir", join(temp, "agents"));
  paired = true;
  const [first] = JSON.parse(await cli("status", "--json"));
  workspace = first.workspace;
  assert.match(workspace, /^[a-f0-9]{16}$/);
  assert.equal(first.connection, "stopped");
  const launch = performance.now();
  if (service) {
    installed = true;
    await cli("service", "install");
  } else await cli("start");
  await until(() => welcomed > 0, "first connection");
  const ready = performance.now();
  await until(() => welcomed >= 2 && denied, "reconnect and refusal");
  const [status] = JSON.parse(await cli("doctor", "--json", "--workspace", workspace));
  assert.equal(status.autostart, service);
  assert.equal(status.connection, "online");
  const count = welcomed;
  await cli("start");
  assert.equal(welcomed, count);
  await cli("tools", "enable", "commands", "--workspace", workspace);
  await cli("restart");
  await until(() => commandExit !== undefined || commandFailure !== undefined, "approved command result");
  if (commandFailure) throw new Error("Approved command rejected by native runner: " + commandFailure);
  assert.equal(commandExit, 0, "Approved command exit code");
  assert(granted, "Approved command output");
  assert.equal(once, 1);
  if (revoke) {
    assert(removeComputer);
    removeComputer();
    const home = join(state, "orgs", workspace);
    await until(
      () =>
        !readFileSync(join(home, "config.json"), "utf8").includes(token) &&
        !existsSync(join(home, "computer-control.json")) &&
        !existsSync(join(home, "computer-supervisor.lock")),
      "revoke credentials and disable startup",
    );
    const [removed] = JSON.parse(await cli("doctor", "--json"));
    assert.equal(removed.connection, "signed-out");
    assert.equal(removed.autostart, false);
    installed = false;
    await cli("logout");
    assert(!closed);
  } else {
    if (service) {
      await cli("service", "uninstall");
      installed = false;
    } else await cli("stop");
    await cli("logout");
    assert(closed);
  }
  paired = false;
  await cli("forget", "--confirm");
  assert(!existsSync(join(state, "orgs", workspace)));
  console.log(
    JSON.stringify({
      platform: process.platform,
      arch: process.arch,
      service,
      welcomed,
      denied,
      granted,
      closed,
      revoke,
      startupMs: Math.round(ready - launch),
      totalMs: Math.round(performance.now() - started),
    }),
  );
} catch (err) {
  if (workspace) {
    const file = join(state, "orgs", workspace, "service.log");
    if (existsSync(file)) {
      const lines = readFileSync(file, "utf8")
        .split("\n")
        .slice(-7)
        .filter((x) => !x.includes(token));
      console.error(lines.join("\n"));
    }
  }
  throw err;
} finally {
  if (paired) await cli("stop").catch(() => {});
  if (installed)
    await cli("service", "uninstall")
      .then(() => {
        installed = false;
      })
      .catch(() => {});
  await server.stop(true);
  if (installed || existsSync(join(state, "orgs", workspace, "computer-control.json"))) {
    console.error("Check test service cleanup in " + temp);
    process.exitCode = 1;
  } else await removeTestDirectory();
}

async function removeTestDirectory() {
  // On Windows the worker and its child probes may still be releasing handles after shutdown.
  // Bun's synchronous recursive rm can ignore maxRetries. Yield between attempts and fail if still busy.
  for (let n = 0; ; n++) {
    try {
      rmSync(temp, { recursive: true, force: true });
      break;
    } catch (error) {
      if (
        process.platform !== "win32" ||
        n >= 90 ||
        !["EBUSY", "ENOTEMPTY", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")
      )
        throw error;
      await Bun.sleep(1000);
    }
  }
}
