import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { ASK_AGAIN, textVerdict } from "../packages/adapters/src/command-policy";

const runner = resolve(process.argv[2] ?? "");
const help = Bun.spawnSync([runner, "--help"]);
assert(help.success && help.stdout.toString().includes("agentes-runner"));
for (const [text, code] of [
  ["echo hello", false],
  ["gh pr merge 12", false],
  ["import subprocess; subprocess.run(['gh','pr','merge','12'])", true],
] as const) {
  const result = Bun.spawnSync([runner, "script-check"], {
    stdin: Buffer.from(JSON.stringify({ text, how: ASK_AGAIN, code })),
  });
  assert(result.success, result.stderr.toString());
  assert.deepEqual(JSON.parse(result.stdout.toString()), textVerdict(text, ASK_AGAIN, code));
}
console.log("Runner help and script policy passed");

const root = mkdtempSync(resolve(tmpdir(), "runner-tasks-"));
try {
  const results = await Promise.allSettled(
    Array.from({ length: 3 }, async () => {
      const dir = mkdtempSync(resolve(root, "task-"));
      await Bun.write(
        resolve(dir, "spec.json"),
        JSON.stringify({ file: runner, args: ["--help"], cwd: dir, maxSeconds: 10 }),
      );
      const child = Bun.spawn([runner, "task-wrapper", dir], { stdout: "inherit", stderr: "inherit" });
      assert.equal(await child.exited, 0);
      assert.equal((await Bun.file(resolve(dir, "exit.json")).json()).exitCode, 0);
      assert.match(await Bun.file(resolve(dir, "stdout.log")).text(), /agentes-runner/);
    }),
  );
  for (const result of results) if (result.status === "rejected") throw result.reason;
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log("Concurrent task wrappers and relaunch passed");

if (!process.argv.includes("--reconnect")) process.exit(0);
// Exercise the real daemon with an ephemeral home and no permissions to run commands.
const home = mkdtempSync(resolve(tmpdir(), "runner-pair-"));
let welcomes = 0;
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req, s) {
    if (s.upgrade(req)) return;
    return Response.json({ token: "agm_synthetic", machineId: "m1", name: "Box", org: { id: "o1", name: "Test" } });
  },
  websocket: {
    message(ws, data) {
      if (JSON.parse(data.toString()).type !== "hello") return;
      ws.send(JSON.stringify({ type: "welcome", machineId: "m1", name: "Box", heartbeatMs: 25000 }));
      if (++welcomes === 1) setTimeout(() => ws.terminate(), 300);
    },
  },
});
try {
  const file = resolve(home, "enroll");
  await Bun.write(file, Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url"));
  const pair = Bun.spawn(
    [
      runner,
      "pair",
      "--server",
      server.url.origin,
      "--no-exec",
      "--home",
      home,
      "--dir",
      resolve(home, "workspace"),
      "--enroll-file",
      file,
    ],
    { stderr: "inherit" },
  );
  assert.equal(await pair.exited, 0);
  const daemon = Bun.spawn([runner, "start", "--home", home], {
    stdout: "inherit",
    stderr: "inherit",
    env: { ...process.env, HOME: home, HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1" },
  });
  try {
    const deadline = Date.now() + 25000;
    while (welcomes < 2 && Date.now() < deadline && daemon.exitCode === null) await Bun.sleep(100);
    assert(welcomes >= 2, "runner did not reconnect");
  } finally {
    daemon.kill();
    await daemon.exited;
  }
} finally {
  server.stop(true);
  rmSync(home, { recursive: true, force: true });
}
console.log("Pair and reconnect passed");
