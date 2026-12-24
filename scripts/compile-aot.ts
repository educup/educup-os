/** Build-only compiler. Never replace the Bun used by the rest of the workspace. */
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const version = "1.5.0";
const targets = {
  "bun-linux-x64-baseline": [
    "linux-x64-baseline",
    "IqKaO8sYyULHJnqfkC7fd8UxtUD92W08UjbQXDmode8b1vu3KOL0FKo3NitCi74Nua1+RESMdBBIyc1fPATCvA==",
    "323303f7f3d43ff465f76d452a6a3a4a95c1493f76a4441b3f819f9a4e197f63",
  ],
  "bun-darwin-arm64": [
    "darwin-aarch64",
    "4TxAYZCfVYcbjWLSCJQHnSHy6MO+XcVeyntguKYiUZfuYsQAVb3M0urLb4e6GkUosL6r3hfbZUwvjKTiG3uNNQ==",
    "1a41a4c12c8d5ea97ae760da50fdd914a8c912214ac12581026530f75f3a3a00",
  ],
  "bun-darwin-x64": [
    "darwin-x64",
    "89GflEv5byPV6J6z+Zxu0l6HOxoNp69bY1gDezNp9Cxjb1Oy+ZHf8+9XrOfEdPxgAItKGsQBzaJTGtHdFYEJRg==",
    "c446966a6e02f8c630c70668432c847c5a2e1638d0495bcd29ba48db4debba5d",
  ],
  "bun-windows-x64-baseline": [
    "windows-x64-baseline",
    "2/oaXi9osI03HetQeB3n2WyXFaU5W3sPCeMzyWZzb+mibraq69EQA2Nl/eWacA4H0dLD0VcTkaVP0ZwmSp3/mA==",
    "19c7f6a954e07af88d7bd7dbdbef6fc8f77a361a2dbd0d11d96f45cb45d0734e",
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
  if (component === "runner")
    return ["apps/server/runner/main.ts", "--define", "AGENTES_AOT:true", "--outfile", output];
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
    // Windows may hold the compiler's files for a moment after it ends (EBUSY). What it built is already written, and a
    // folder left in the temporary one is no reason to lose it.
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (error) {
      console.warn(`Left ${dir} behind: ${error}`);
    }
  }
}
