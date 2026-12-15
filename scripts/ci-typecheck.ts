/**
 * Parallel per-package typecheck runner for CI.
 *
 * TypeScript 7 (`tsgo`) is a multithreaded Go compiler, so launching one package per core on a 4-vCPU runner causes
 * scheduler contention and slows the heaviest package (`apps/web`). By default this runner splits cores into
 * `floor(cores / 2)` worker slots (capped at 4) and sets `GOMAXPROCS = floor(cores / concurrency)` per child process,
 * giving each `tsgo` process at least 2 threads with zero oversubscription (e.g. 2 workers x 2 threads on 4 vCPUs).
 * Heaviest packages start first so the slowest package never sits in the tail.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname } from "node:path";

/** Heaviest workspace packages first so long typechecks start at t=0 rather than tailing behind small packages. */
const PRIORITY = ["apps/web", "apps/server", "packages/engine", "apps/mobile", "apps/desktop"];

export interface WorkerPlan {
  concurrency: number;
  gomaxprocs: number;
}

/**
 * Chooses package concurrency and per-process `GOMAXPROCS` so multithreaded `tsgo` processes saturate all available
 * cores without fighting over them (e.g. 4 cores -> 2 packages x GOMAXPROCS=2).
 */
export function planTypecheckWorkers(cores: number, requestedConcurrency?: number): WorkerPlan {
  const safeCores = Math.max(1, Math.floor(cores));
  const defaultConcurrency = Math.max(1, Math.min(4, Math.floor(safeCores / 2)));
  const concurrency =
    requestedConcurrency && Number.isFinite(requestedConcurrency) && requestedConcurrency >= 1
      ? Math.floor(requestedConcurrency)
      : defaultConcurrency;
  const gomaxprocs = Math.max(1, Math.floor(safeCores / concurrency));
  return { concurrency, gomaxprocs };
}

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

async function runOne(dir: string, timeoutSeconds: number, gomaxprocs: number): Promise<PackageResult> {
  const started = Date.now();
  const proc = Bun.spawn(["bun", "run", "typecheck"], {
    cwd: dir,
    env: {
      ...process.env,
      GOMAXPROCS: process.env.GOMAXPROCS || String(gomaxprocs),
    },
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
  const requestedConcurrency = value("--concurrency") ? Number(value("--concurrency")) : undefined;
  const { concurrency, gomaxprocs } = planTypecheckWorkers(availableParallelism(), requestedConcurrency);
  const timeoutSeconds = Math.max(1, Number(value("--timeout")) || 300);
  const logFile = value("--log") ?? "typecheck.log";
  const timesFile = value("--times") ?? "typecheck-times.log";

  const dirs = discoverTypecheckPackages();
  const results = await runTypecheckPool(dirs, concurrency, (dir) => runOne(dir, timeoutSeconds, gomaxprocs));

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
