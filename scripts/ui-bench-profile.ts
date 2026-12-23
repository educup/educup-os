/**
 * What a profile of ui-bench.ts spent its time on, named by the app's own sources through the build's source maps:
 * the functions with the most time of their own, and the ones with the most below them.
 *
 *   bun scripts/ui-bench-profile.ts <file.cpuprofile> [--top 40] [--dist apps/web/dist]
 */
import { existsSync, readFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values: flags, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: { top: { type: "string", default: "40" }, dist: { type: "string" } },
});
const dist = resolve(flags.dist ?? join(import.meta.dir, "../apps/web/dist"));
interface Node {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number };
  children?: number[];
}
const profile = JSON.parse(readFileSync(positionals[0] as string, "utf8")) as {
  nodes: Node[];
  samples: number[];
  timeDeltas: number[];
};

const maps = new Map<string, SourceMap | null>();
function mapOf(url: string) {
  const file = url.replace(/^https?:\/\/[^/]+\//, "").replace(/[?#].*$/, "");
  let map = maps.get(file);
  if (map === undefined) {
    const path = join(dist, `${file}.map`);
    map = file.endsWith(".js") && existsSync(path) ? new SourceMap(JSON.parse(readFileSync(path, "utf8"))) : null;
    maps.set(file, map);
  }
  return map;
}
function nameOf({ callFrame: f }: Node) {
  const map = f.url && mapOf(f.url);
  if (!map) return `${f.functionName || "(anonymous)"} ${f.url.split("/").pop() ?? ""}`.trim();
  const at = map.findEntry(f.lineNumber, f.columnNumber) as {
    originalSource?: string;
    originalLine?: number;
    name?: string;
  };
  const source = (at.originalSource ?? "?")
    .replace(/^(\.\.\/)+/, "")
    .replace(/^.*node_modules\/(?!.*node_modules\/)/, "~");
  return `${at.name || f.functionName || "(anonymous)"} ${source}:${(at.originalLine ?? 0) + 1}`;
}

const byId = new Map(profile.nodes.map((n) => [n.id, n]));
const own = new Map<number, number>();
for (const [i, id] of profile.samples.entries()) own.set(id, (own.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0) / 1000);
const self = new Map<string, number>();
const below = new Map<string, number>();
const names = new Map(profile.nodes.map((n) => [n.id, nameOf(n)]));
const add = (to: Map<string, number>, key: string, ms: number) => to.set(key, (to.get(key) ?? 0) + ms);
/** A name met again under itself is counted once. */
function walk(id: number, open: Set<string>): number {
  const name = names.get(id) as string;
  const mine = own.get(id) ?? 0;
  add(self, name, mine);
  const first = !open.has(name);
  if (first) open.add(name);
  let total = mine;
  for (const child of byId.get(id)?.children ?? []) total += walk(child, open);
  if (first) {
    open.delete(name);
    add(below, name, total);
  }
  return total;
}
const root = profile.nodes[0] as Node;
const all = walk(root.id, new Set());
const idle = self.get("(idle)") ?? 0;
const top = (of: Map<string, number>) =>
  [...of]
    .filter(([name]) => !/^\((idle|root)\)/.test(name))
    .sort((a, b) => b[1] - a[1])
    .slice(0, Number(flags.top))
    .map(([name, ms]) => `${ms.toFixed(0).padStart(6)}  ${name}`)
    .join("\n");
console.log(
  `busy ${(all - idle).toFixed(0)} ms of ${all.toFixed(0)}\n\nOwn time, ms\n${top(self)}\n\nWith what it calls, ms\n${top(below)}`,
);
