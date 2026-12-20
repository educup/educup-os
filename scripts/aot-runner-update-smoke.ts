import { strict as assert } from "node:assert";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RUNNER_RELEASE } from "../packages/adapters/src/machine-protocol";

if (process.platform !== "linux" || process.arch !== "x64" || process.getuid?.() === 0)
  throw Error("Run on Linux x64 as an ordinary user");
const binary = process.argv[2];
if (!binary) throw Error("Pass the compiled Linux runner path");
const result = await Bun.build({ entrypoints: ["apps/server/runner/main.ts"], target: "node" });
if (!result.success) throw Error("Could not bundle the launcher");
const launcher = await result.outputs[0]?.text();
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const pub = publicKey.export({ format: "pem", type: "spki" }).toString().split("\n")[1];
assert(launcher && pub);
for (const fail of [false, true]) {
  const root = mkdtempSync(join(tmpdir(), "testmanaged-"));
  const bytes = fail ? Buffer.from("#!/bin/sh\nexit 1\n") : readFileSync(binary);
  const sig = sign(
    null,
    Buffer.from(
      ["educup-runner", RUNNER_RELEASE, "linux-x64", createHash("sha256").update(bytes).digest("hex")].join("\n"),
    ),
    privateKey,
  );
  let count = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req, s) {
      if (s.upgrade(req)) return;
      if (req.url.endsWith("runner-update")) {
        const report = (await req.json()) as { build: string; state: string; capable: boolean };
        console.log(report.build, report.state, report.capable);
        return Response.json({ update: report.build === "JIT" ? { version: RUNNER_RELEASE, id: "auto" } : null });
      }
      return new Response(req.url.endsWith(".sig") ? sig : bytes);
    },
    websocket: {
      message(ws, msg) {
        if (JSON.parse(msg.toString()).type === "hello") {
          count++;
          ws.send(JSON.stringify({ type: "welcome", machineId: "m1", name: "Box", heartbeatMs: 25000 }));
        }
      },
    },
  });
  writeFileSync(
    `${root}/config.json`,
    JSON.stringify({
      server: server.url.origin,
      token: "agm_synthetic",
      machineId: "m1",
      name: "Box",
      workspace: `${root}/workspace`,
      exec: false,
    }),
  );
  writeFileSync(
    `${root}/runner.mjs`,
    launcher
      .replace(/MCowBQYDK2VwAyEA[^\n]+/, pub)
      .replaceAll("https://github.com/educup/educup-os/releases/download", server.url.origin),
  );
  const daemon = Bun.spawn([process.execPath, `${root}/runner.mjs`, "start", "--home", root], {
    env: { ...process.env, HOME: root },
    stderr: "inherit",
    stdout: "inherit",
  });
  try {
    const deadline = Date.now() + 18000;
    const state = `${root}/runner-releases/${fail ? "failure" : "active"}`;
    while (
      Date.now() < deadline &&
      daemon.exitCode === null &&
      (count < 2 || !existsSync(state) || readFileSync(state, "utf8") !== (fail ? "rolledBack" : RUNNER_RELEASE))
    )
      await Bun.sleep(150);
    assert(count >= 2);
    assert.equal(readFileSync(state, "utf8"), fail ? "rolledBack" : RUNNER_RELEASE);
    console.log(fail ? "rollback OK" : "upgrade OK");
  } finally {
    daemon.kill();
    await daemon.exited;
    server.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
}
