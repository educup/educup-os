/** Build-only compiler. Never replace the Bun used by the rest of the workspace. */
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const version = "1.4.5-canary.20261218.1";
const targets = {
  "bun-linux-x64-baseline": [
    "linux-x64-baseline",
    "p3D8pDUflGXwwX/mx7/CXDnNzc3QrXKOVgHQoEuRXCzA3f0mf6qrboyqlSVVZcsogmC2Wx71Qrl1yndl3e2rHg==",
    "a79572a19850edc090b0003c4eb398665c0dd22a6e6f42c669f2ffa271d74a71",
  ],
  "bun-darwin-arm64": [
    "darwin-aarch64",
    "5DbgS8PB5QHtByKWVOa32M/IxkIsKO4xUwx4RH4G9df5EqYD4g3KLZzK1vseUzLACkWwY26Q8vbRoRF5tbCQkQ==",
    "033bcf6938416ce3e34b275afd9ad8d21e06074e7839d30d15b1cf067fc9ea77",
  ],
  "bun-darwin-x64": [
    "darwin-x64",
    "wFIQ+TX2FP3IbKnj7/rfW/Q5sfICFtoAaky3JnEzhMEq2NBtgZhKZVLFNKB3+6XAX26seSals3k9OJVv3b/bKQ==",
    "980be52e1b3af7aaf5abeb595215f743c732c06949d0e3d7ad9ce2422720b180",
  ],
  "bun-windows-x64-baseline": [
    "windows-x64-baseline",
    "1jfg6N3zGHCJ8traoKGnWEeH1H8F8kbqO8Kcco5i7yRraGXwzqmx8k2sK+URlNaQnXkocbgVblzelFjq1mENNw==",
    "a251f2ff437073435dc238a6d2aa42b9a4faed995537ffcddde1c6c0d67a61ce",
  ],
} as const;

export function targetOf(target: string) {
  if (!Object.hasOwn(targets, target)) throw Error("Unsupported AOT target");
  const [pkg, integrity, digest] = targets[target as keyof typeof targets];
  return { pkg, integrity, digest };
}

export async function compiler(dir: string, target: string) {
  const { pkg, integrity, digest } = targetOf(target);
  const os = process.platform === "win32" ? "windows" : process.platform;
  if (
    (pkg === "darwin-aarch64" && process.arch !== "arm64") ||
    !pkg.startsWith(`${os}-`) ||
    (process.arch !== "x64" && !(process.arch === "arm64" && os === "darwin"))
  )
    throw Error("Incompatible AOT builder");
  const filename = os === "windows" ? "bun.exe" : "bun";
  const url = `https://registry.npmjs.org/@oven/bun-${pkg}/-/bun-${pkg}-${version}.tgz`;
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw Error(`Compiler download failed (${response.status})`);
  const archive = await response.bytes();
  if (new Bun.CryptoHasher("sha512").update(archive).digest("base64") !== integrity)
    throw Error("Compiler archive integrity mismatch");
  const file = (await new Bun.Archive(archive).files()).get(`package/bin/${filename}`);
  if (!file || new Bun.CryptoHasher("sha256").update(await file.bytes()).digest("hex") !== digest)
    throw Error("Compiler binary integrity mismatch");
  const path = join(dir, filename);
  await Bun.write(path, file);
  chmodSync(path, 0o700);
  return path;
}

export function compileArgs(root: string, component: string, output: string) {
  if (component === "runner") return ["apps/server/runner/main.ts", "--outfile", output];
  if (component !== "server") throw Error("Expected server or runner");
  // The watchdog must be an additional entrypoint so it runs on its own thread.
  return [
    "--define",
    `AGENTES_IMAGE_ROOT:${JSON.stringify(root)}`,
    "apps/server/src/main.ts",
    "apps/server/src/freeze-watch-worker.ts",
    "--outfile",
    output,
  ];
}

if (import.meta.main) {
  const [, , component, output] = process.argv;
  if (!component || !output) throw Error("Usage: bun scripts/compile-aot.ts server|runner <output>");
  const root = resolve(import.meta.dir, "..");
  const args = compileArgs(root, component, resolve(output));
  const dir = mkdtempSync(join(tmpdir(), "educup-compiler-"));
  try {
    const bun = await compiler(dir, component === "server" ? "bun-linux-x64-baseline" : (process.argv[4] ?? ""));
    if (component === "runner") {
      const probe = join(dir, process.platform === "win32" ? "probe.exe" : "probe");
      for (const cmd of [
        [bun, "compile", "--no-script", "scripts/aot-runner-runtime.ts", "--outfile", probe],
        [probe],
      ]) {
        const check = Bun.spawnSync(cmd, { cwd: root, stdout: "inherit", stderr: "inherit", timeout: 120000 });
        if (!check.success) throw Error("Runner runtime probe failed");
      }
    }
    const result = Bun.spawnSync([bun, "compile", "--no-script", ...args], {
      cwd: root,
      stdout: "inherit",
      stderr: "inherit",
    });
    if (!result.success) throw Error(`AOT build failed (${result.signalCode ?? result.exitCode})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
