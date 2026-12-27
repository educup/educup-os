/** Linux comparison of the same build, profile, local server and inactive agent. Excludes the GUI and
 * the loopback fixture. Count the supervisor too. Read proportional resident memory and CPU over idle time. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const binary = resolve(process.argv[2] ?? "");
if (process.platform !== "linux" || !process.argv[2]) throw Error("Pass the Linux runner candidate");
const ticks = Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }));
for (const service of [false, true]) {
  const home = mkdtempSync(join(tmpdir(), "idle-computer-"));
  const start = performance.now();
  let ready = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, s) {
      if (s.upgrade(req)) return;
      return Response.json({});
    },
    websocket: {
      message(ws, raw) {
        const msg = JSON.parse(raw.toString());
        if (msg.type !== "hello") return;
        ready = performance.now();
        ws.send(JSON.stringify({ type: "welcome", machineId: "unit", name: "Box", heartbeatMs: 25000 }));
      },
    },
  });
  const write = (name: string, obj: unknown) => writeFileSync(join(home, name), JSON.stringify(obj), { mode: 0o600 });
  write("config.json", {
    name: "Box",
    orgId: "org",
    orgName: "Test",
    token: "agm_synthetic",
    machineId: "unit",
    server: "http://127.0.0.1:" + server.port,
    exec: false,
    workspace: join(home, "workspace"),
    ...(service ? {} : { managedBy: "desktop" }),
  });
  if (service) write("educup-service.json", { schema: 1, installed: false, id: "0123456789abcdef", home });
  const proc = Bun.spawn([binary, service ? "computer-daemon" : "app", "--home", home], {
    cwd: home,
    stdin: "pipe",
    stdout: "ignore",
    stderr: "ignore",
    env: {
      HOME: home,
      PATH: "/usr/bin:/bin",
      TMPDIR: home,
      EDUCUP_OS_CLI_UPDATES: "off",
      HTTPS_PROXY: "http://127.0.0.1:1",
      NO_PROXY: "127.0.0.1",
    },
  });
  try {
    for (let i = 0; i < 600 && !ready; i++) await Bun.sleep(50);
    if (!ready) throw Error("No welcome from " + (service ? "service" : "desktop"));
    const ids = [...new Set<number>([proc.pid, JSON.parse(readFileSync(join(home, "runner.lock"), "utf8")).pid])];
    await Bun.sleep(5000);
    const cpu = () =>
      ids.reduce((sum, id) => {
        const text = readFileSync("/proc/" + id + "/stat", "utf8");
        const values = text.slice(text.lastIndexOf(") ") + 2).split(" ");
        return sum + Number(values[11]) + Number(values[12]);
      }, 0);
    const before = cpu();
    const at = performance.now();
    await Bun.sleep(15000);
    const cpuPercent = ((cpu() - before) * 100000) / (ticks * (performance.now() - at));
    const pss = ids.reduce(
      (sum, id) => sum + Number(/^Pss:\s*(\d+)/m.exec(readFileSync("/proc/" + id + "/smaps_rollup", "utf8"))?.[1]),
      0,
    );
    console.log(
      JSON.stringify({
        mode: service ? "user service" : "desktop runner",
        startupMs: Math.round(ready - start),
        processes: ids.length,
        pssMiB: Number((pss / 1024).toFixed(1)),
        cpuPercent: Number(cpuPercent.toFixed(2)),
      }),
    );
  } finally {
    if (service) proc.kill("SIGTERM");
    else proc.stdin.end();
    const deadline = setTimeout(() => proc.kill("SIGKILL"), 10000);
    await proc.exited;
    clearTimeout(deadline);
    await server.stop(true);
    rmSync(home, { recursive: true, force: true });
  }
}
