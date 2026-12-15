import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  balanceShards,
  discoverTestFiles,
  orderShardFiles,
  parseReserves,
  parseShardSpec,
  parseWeightRules,
  weightMultiplierForPath,
} from "./ci-shard";

describe("ci-shard", () => {
  test("parses shard specs and reserves and rejects out-of-range inputs", () => {
    expect(parseShardSpec("3/10")).toEqual({ index: 3, count: 10 });
    expect(parseReserves(["1:250000", "1:50000", "3:1000"], 4)).toEqual([300000, 0, 1000, 0]);
    for (const bad of [undefined, "", "0/4", "5/4", "1/0", "a/b"]) {
      expect(() => parseShardSpec(bad)).toThrow();
    }
    for (const bad of ["0:10", "5:10", "1:-5", "1"]) {
      expect(() => parseReserves([bad], 4)).toThrow();
    }
  });

  test("partitions every file into exactly one shard with balanced total weight", () => {
    const files = Array.from({ length: 40 }, (_, i) => ({
      path: `pkg/t-${String(i).padStart(2, "0")}.test.ts`,
      weight: (i + 1) * 1000,
    }));
    const shards = balanceShards(files, 4);
    expect(shards).toHaveLength(4);
    expect(shards.flat().sort()).toEqual(files.map((f) => f.path).sort());

    const weightByPath = new Map(files.map((f) => [f.path, f.weight]));
    const totals = shards.map((s) => s.reduce((sum, p) => sum + (weightByPath.get(p) ?? 0), 0));
    expect(Math.max(...totals) - Math.min(...totals)).toBeLessThanOrEqual(2000);
  });

  test("honors per-shard weight reserves so a shard with a post-step receives fewer files", () => {
    const files = Array.from({ length: 20 }, (_, i) => ({ path: `f${i}.test.ts`, weight: 10_000 }));
    const shards = balanceShards(files, 4, [40_000, 0, 0, 0]);
    expect(shards[0]?.length).toBeLessThan(shards[1]?.length ?? 0);
    expect(shards.flat().sort()).toEqual(files.map((f) => f.path).sort());
  });

  test("starts with the single heaviest file then interleaves light and heavy files", () => {
    const ordered = orderShardFiles([
      { path: "small-1.test.ts", weight: 100 },
      { path: "small-2.test.ts", weight: 200 },
      { path: "med.test.ts", weight: 500 },
      { path: "large.test.ts", weight: 900 },
      { path: "huge.test.ts", weight: 5000 },
    ]);
    expect(ordered).toEqual(["huge.test.ts", "small-1.test.ts", "large.test.ts", "small-2.test.ts", "med.test.ts"]);
  });

  test("parses glob weight rules, applies the largest matching factor, and rejects invalid specs", () => {
    const rules = parseWeightRules(["apps/web/**/*.tsx:6", "**/*real-server*.test.*:100", "packages/engine/**:12"]);
    expect(weightMultiplierForPath("apps/web/test/foo.test.tsx", rules)).toBe(6);
    expect(weightMultiplierForPath("apps/web/test/live-real-server.test.tsx", rules)).toBe(100);
    expect(weightMultiplierForPath("packages/engine/test/router.test.ts", rules)).toBe(12);
    expect(weightMultiplierForPath("packages/client/test/a.test.ts", rules)).toBe(1);
    for (const bad of ["", ":5", "apps/web/**:0", "apps/web/**:-2", "apps/web/**:abc", "apps/web/**"]) {
      expect(() => parseWeightRules([bad])).toThrow();
    }
  });

  test("discovers directories, globs and explicit files while skipping node_modules and dist", () => {
    const root = mkdtempSync(join(tmpdir(), "ci-shard-"));
    try {
      mkdirSync(join(root, "pkg/test"), { recursive: true });
      mkdirSync(join(root, "pkg/node_modules/dep"), { recursive: true });
      mkdirSync(join(root, "pkg/dist"), { recursive: true });
      mkdirSync(join(root, "engine/test/sub"), { recursive: true });
      writeFileSync(join(root, "pkg/test/a.test.ts"), "");
      writeFileSync(join(root, "pkg/test/helper.ts"), "");
      writeFileSync(join(root, "pkg/node_modules/dep/ignored.test.ts"), "");
      writeFileSync(join(root, "pkg/dist/ignored.test.ts"), "");
      writeFileSync(join(root, "engine/test/top.test.ts"), "");
      writeFileSync(join(root, "engine/test/sub/nested.test.ts"), "");

      expect(discoverTestFiles(["engine/test/*.test.ts", "pkg"], root)).toEqual([
        "engine/test/top.test.ts",
        "pkg/test/a.test.ts",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
