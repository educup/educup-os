/**
 * Parallel per-package typecheck runner for CI.
 *
 * Runs every workspace package with a `typecheck` script, up to `--concurrency` packages at once, scheduling known
 * heaviest packages first so the slowest package never starts late. Each package still has its own timeout, logs
 * (concatenated into `--log`), and timing line (written to `--times`), matching CI's previous per-package diagnostics.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname } from "node:path";

/** Heaviest workspace packages first so long typechecks start at t=0 rather than tailing behind small packages. */
const PRIORITY = ["apps/web", "apps/server", "packages/engine", "apps/mobile", "apps/desktop"];

export function sortPackagesForSchedule(dirs: string[]): string[] {
  const rank = (dir: string) => {
    const idx = PRIORITY.indexOf(dir);
    return idx >= 0 ? idx : PRIORITY.length;
  };
  return [...dirs].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

export function discoverTypecheckPackages(cwd = process.cwd()): string[] {
  const ls = Bun.spawnSync(["git", "ls-files", "*/package.json"], { cwd });
  if (!ls.success) throw new Error(`git ls-files failed: ${ls.stderr.toString()}`);
  const dirs = new Set<string>();
  for (const file of ls.stdout.toString().split("\n").filter(Boolean)) {
    const pkg = JSON.parse(readFileSync(`${cwd}/${file}`, "utf8")) as { scripts?: Record<string, string> };
    if (pkg.scripts?.typecheck) dirs.add(dirname(file));
  }
  return [...dirs].sort();
}

export interface PackageResult {
  dir: string;
  seconds: number;
  exitCode: number;
  output: string;
}

async function runOne(dir: string, timeoutSeconds: number): Promise<PackageResult> {
  const started = Date.now();
  const proc = Bun.spawn(["bun", "run", "typecheck"], {
    cwd: dir,
    stdout: "pipe",
    stderr: "pipe",
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, timeoutSeconds * 1000);
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(timer);
  const exitCode = timedOut ? 124 : code;
  const seconds = Math.round((Date.now() - started) / 1000);
  return { dir, seconds, exitCode, output: stdout + stderr };
}

export async function runTypecheckPool(
  dirs: string[],
  concurrency: number,
  runner: (dir: string) => Promise<PackageResult>,
): Promise<PackageResult[]> {
  const queue = sortPackagesForSchedule(dirs);
  const results: PackageResult[] = [];
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(concurrency, queue.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < queue.length) {
        const dir = queue[cursor++] as string;
        results.push(await runner(dir));
      }
    }),
  );
  return results.sort((a, b) => a.dir.localeCompare(b.dir));
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const value = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  const concurrency = Math.max(1, Number(value("--concurrency")) || availableParallelism());
  const timeoutSeconds = Math.max(1, Number(value("--timeout")) || 300);
  const logFile = value("--log") ?? "typecheck.log";
  const timesFile = value("--times") ?? "typecheck-times.log";

  const dirs = discoverTypecheckPackages();
  const results = await runTypecheckPool(dirs, concurrency, (dir) => runOne(dir, timeoutSeconds));

  let status = 0;
  const allLogs: string[] = [];
  const allTimes: string[] = [];
  for (const r of results) {
    if (r.output) {
      process.stdout.write(r.output);
      allLogs.push(r.output);
    }
    const line = `${r.dir}: ${r.seconds}s, exit ${r.exitCode}`;
    console.log(line);
    allTimes.push(line);
    if (r.exitCode !== 0) {
      console.log(`::error::Typecheck failed in ${r.dir} (exit ${r.exitCode}; 124 = over ${timeoutSeconds}s)`);
      status = 1;
    }
  }
  writeFileSync(logFile, allLogs.join(""));
  writeFileSync(timesFile, `${allTimes.join("\n")}\n`);
  process.exitCode = status;
}
