/**
 * Deterministic balanced test sharding for CI (`bun test --parallel`).
 *
 * Splits discovered test files into `count` shards by weighted file byte size (longest-processing-time-first greedy
 * bin packing), with optional glob multipliers (`--weight <glob>:<factor>`) for suites whose runtime cost per KiB
 * differs sharply (e.g. PGlite/engine integration tests vs unit tests) and optional per-shard weight reserves
 * (`--reserve <shard>:<weight>`) for shards that also run a separate post-step such as privacy proofs. Inside each
 * shard, places the single heaviest file first so it starts immediately on worker 1 and never sits in the tail, then
 * interleaves remaining files from lightest and heaviest ends so parallel workers do not open with four heavy files
 * competing at once.
 *
 * Usage:
 *   bun scripts/ci-shard.ts --shard 3/10 [--weight 'packages/engine/**:12'] [--reserve 1:2500000] <paths...>
 */
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const TEST_FILE = /(?:[._](?:test|spec))\.(?:ts|tsx|js|jsx|mts|cts|mjs|cjs)$/;
const SKIP_DIRS = new Set(["node_modules", "dist", ".git"]);

export interface ShardSpec {
  index: number;
  count: number;
}

export interface WeightedFile {
  path: string;
  weight: number;
}

export interface WeightRule {
  pattern: string;
  factor: number;
  glob: Bun.Glob;
}

export function parseShardSpec(spec: string | undefined): ShardSpec {
  const m = spec?.match(/^(\d+)\/(\d+)$/);
  const index = Number(m?.[1]);
  const count = Number(m?.[2]);
  if (!m || count < 1 || index < 1 || index > count) {
    throw new Error(`--shard ${spec ?? ""}: expected <index>/<count> with 1 <= index <= count`);
  }
  return { index, count };
}

export function parseReserves(specs: string[], count: number): number[] {
  const reserves = Array.from({ length: count }, () => 0);
  for (const spec of specs) {
    const m = spec.match(/^(\d+):(\d+)$/);
    const index = Number(m?.[1]);
    const bytes = Number(m?.[2]);
    if (!m || index < 1 || index > count) {
      throw new Error(`--reserve ${spec}: expected <shard>:<bytes> with 1 <= shard <= ${count}`);
    }
    reserves[index - 1] = (reserves[index - 1] ?? 0) + bytes;
  }
  return reserves;
}

export function parseWeightRules(specs: string[]): WeightRule[] {
  const rules: WeightRule[] = [];
  for (const spec of specs) {
    const sep = spec.lastIndexOf(":");
    const pattern = sep > 0 ? spec.slice(0, sep) : "";
    const factor = sep > 0 ? Number(spec.slice(sep + 1)) : Number.NaN;
    if (!pattern || !Number.isFinite(factor) || factor <= 0) {
      throw new Error(`--weight ${spec}: expected <glob>:<positive-number>`);
    }
    rules.push({ pattern, factor, glob: new Bun.Glob(pattern) });
  }
  return rules;
}

/** Returns the largest matching `--weight` factor for `path`, or `1` when no rule matches. */
export function weightMultiplierForPath(path: string, rules: WeightRule[]): number {
  let factor = 1;
  for (const rule of rules) {
    if (rule.glob.match(path)) factor = Math.max(factor, rule.factor);
  }
  return factor;
}

function walkDir(dir: string, root: string, out: Set<string>) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkDir(join(dir, entry.name), root, out);
    } else if (entry.isFile() && TEST_FILE.test(entry.name)) {
      out.add(relative(root, join(dir, entry.name)).replaceAll("\\", "/"));
    }
  }
}

/** Expands directories, globs and explicit file paths into a sorted, deduplicated list of test files. */
export function discoverTestFiles(inputs: string[], root = process.cwd()): string[] {
  const found = new Set<string>();
  for (const input of inputs) {
    if (/[*?[\]{}]/.test(input)) {
      for (const match of new Bun.Glob(input).scanSync({ cwd: root, onlyFiles: true })) {
        if (TEST_FILE.test(match)) found.add(match.replaceAll("\\", "/"));
      }
      continue;
    }
    const full = join(root, input);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walkDir(full, root, found);
    } else if (stat.isFile()) {
      found.add(relative(root, full).replaceAll("\\", "/"));
    }
  }
  return [...found].sort();
}

/**
 * Orders a shard's files to avoid both tail stragglers and startup contention: the single heaviest file runs first so
 * it never starts late, and the rest interleave lightest-then-heaviest so parallel workers mix light and heavy files.
 */
export function orderShardFiles(files: WeightedFile[]): string[] {
  if (files.length <= 2) return files.map((f) => f.path);
  const byWeightDesc = [...files].sort((a, b) => b.weight - a.weight || a.path.localeCompare(b.path));
  const out: string[] = [(byWeightDesc[0] as WeightedFile).path];
  let hi = 1;
  let lo = byWeightDesc.length - 1;
  let takeLight = true;
  while (hi <= lo) {
    if (takeLight) {
      out.push((byWeightDesc[lo] as WeightedFile).path);
      lo -= 1;
    } else {
      out.push((byWeightDesc[hi] as WeightedFile).path);
      hi += 1;
    }
    takeLight = !takeLight;
  }
  return out;
}

/** Partitions `files` across `count` shards by weight using greedy LPT with optional per-shard reserves. */
export function balanceShards(files: WeightedFile[], count: number, reserves?: number[]): string[][] {
  if (count < 1) throw new Error("shard count must be at least 1");
  const totals = Array.from({ length: count }, (_, i) => reserves?.[i] ?? 0);
  const buckets: WeightedFile[][] = Array.from({ length: count }, () => []);
  const sorted = [...files].sort((a, b) => b.weight - a.weight || a.path.localeCompare(b.path));
  for (const file of sorted) {
    let best = 0;
    for (let i = 1; i < count; i++) {
      if ((totals[i] as number) < (totals[best] as number)) best = i;
    }
    (buckets[best] as WeightedFile[]).push(file);
    totals[best] = (totals[best] as number) + file.weight;
  }
  return buckets.map(orderShardFiles);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let shardArg: string | undefined;
  const reserveArgs: string[] = [];
  const weightArgs: string[] = [];
  const paths: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--shard") {
      shardArg = args[++i];
    } else if (a.startsWith("--shard=")) {
      shardArg = a.slice("--shard=".length);
    } else if (a === "--reserve") {
      const next = args[++i];
      if (!next) throw new Error("--reserve requires <shard>:<weight>");
      reserveArgs.push(next);
    } else if (a.startsWith("--reserve=")) {
      reserveArgs.push(a.slice("--reserve=".length));
    } else if (a === "--weight") {
      const next = args[++i];
      if (!next) throw new Error("--weight requires <glob>:<factor>");
      weightArgs.push(next);
    } else if (a.startsWith("--weight=")) {
      weightArgs.push(a.slice("--weight=".length));
    } else {
      paths.push(a);
    }
  }
  if (!paths.length) {
    throw new Error("Usage: ci-shard.ts --shard <n>/<count> [--weight <glob>:<factor>] [--reserve <n>:<w>] <paths...>");
  }
  const { index, count } = parseShardSpec(shardArg);
  const reserves = parseReserves(reserveArgs, count);
  const weightRules = parseWeightRules(weightArgs);
  const discovered = discoverTestFiles(paths);
  const weighted = discovered.map((path) => {
    const bytes = Math.max(1, statSync(path).size);
    const factor = weightMultiplierForPath(path, weightRules);
    return { path, weight: Math.max(1, Math.round(bytes * factor)) };
  });
  const shards = balanceShards(weighted, count, reserves);
  const selected = shards[index - 1] ?? [];
  const totalBytes = selected.reduce((sum, path) => sum + statSync(path).size, 0);
  console.error(
    `shard ${index}/${count}: ${selected.length}/${discovered.length} files (${Math.round(totalBytes / 1024)} KiB)`,
  );
  for (const file of selected) console.log(file);
}
