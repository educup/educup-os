/**
 * What keeps things alive, from the heaps `ui-bench-session.ts --snapshots` leaves (or any Chrome heap snapshot): the
 * kinds of objects there are more of in the second, and what holds the elements that left the page, by the shortest
 * way from the window to each. Read a build of `--minify false`: its names are the code's.
 *
 *   bun scripts/ui-bench-heap.ts <before.heapsnapshot> <after.heapsnapshot> [--top 25] [--of <constructor>] [--without <name>,…]
 *
 * `--of` shows what holds the objects of that constructor instead (`--of Message`). `--without` leaves out what these
 * variables and properties hold, as if it were fixed already: what else would keep the same things alive.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values: flags, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: { top: { type: "string", default: "25" }, of: { type: "string" }, without: { type: "string", default: "" } },
});
const TOP = Number(flags.top);
const without = new Set(
  flags.without
    .split(",")
    .filter(Boolean)
    .map((n) => `.${n}`),
);

interface Raw {
  snapshot: {
    meta: { node_fields: string[]; node_types: [string[]]; edge_fields: string[]; edge_types: [string[]] };
    node_count: number;
  };
  nodes: number[];
  edges: number[];
  strings: string[];
}

function read(file: string) {
  const raw = JSON.parse(readFileSync(file, "utf8")) as Raw;
  const { node_fields: nf, node_types: nt, edge_fields: ef, edge_types: et } = raw.snapshot.meta;
  const N = nf.length;
  const E = ef.length;
  const [type, name, size, edges, off] = ["type", "name", "self_size", "edge_count", "detachedness"].map((f) =>
    nf.indexOf(f),
  ) as [number, number, number, number, number];
  const [eType, eName, eTo] = ["type", "name_or_index", "to_node"].map((f) => ef.indexOf(f)) as [
    number,
    number,
    number,
  ];
  const count = raw.nodes.length / N;
  const at = (i: number, f: number) => raw.nodes[i * N + f] as number;
  const typeOf = (i: number) => nt[0][at(i, type)] as string;
  const nameOf = (i: number) => raw.strings[at(i, name)] as string;
  const first = new Uint32Array(count + 1);
  for (let i = 0; i < count; i++) first[i + 1] = (first[i] as number) + at(i, edges);
  const kinds = new Map<string, { n: number; size: number }>();
  for (let i = 0; i < count; i++) {
    const t = typeOf(i);
    const k = t === "object" || t === "native" ? nameOf(i).slice(0, 80) : `(${t})`;
    const e = kinds.get(k) ?? { n: 0, size: 0 };
    kinds.set(k, e);
    e.n++;
    e.size += at(i, size);
  }
  const edge = (e: number) => {
    const t = et[0][raw.edges[e * E + eType] as number];
    const n = raw.edges[e * E + eName] as number;
    return t === "element" || t === "hidden" ? "[]" : `.${raw.strings[n]}`;
  };
  // The shortest way from the root to each, by what holds: never a weak reference.
  const from = new Int32Array(count).fill(-1);
  const by = new Int32Array(count).fill(-1);
  const queue = new Uint32Array(count);
  let tail = 1;
  from[0] = 0;
  for (let head = 0; head < tail; head++) {
    const i = queue[head] as number;
    for (let e = first[i] as number; e < (first[i + 1] as number); e++) {
      if (et[0][raw.edges[e * E + eType] as number] === "weak") continue;
      if (without.has(edge(e))) continue;
      // A weak map's table doesn't keep a value: its key does, and has an edge of its own to it.
      if (typeOf(i) === "array" && / pair in WeakMap /.test(edge(e))) continue;
      const to = (raw.edges[e * E + eTo] as number) / N;
      if (from[to] !== -1) continue;
      from[to] = i;
      by[to] = e;
      queue[tail++] = to;
    }
  }
  const way = (i: number) => {
    const steps: string[] = [];
    for (let n = i; n > 0 && steps.length < 5000; n = from[n] as number)
      steps.push(`${edge(by[n] as number)} ${nameOf(n).slice(0, 60) || `(${typeOf(n)})`}`);
    return steps.reverse();
  };
  return {
    count,
    kinds,
    typeOf,
    nameOf,
    way,
    reached: (i: number) => from[i] !== -1,
    gone: (i: number) => off >= 0 && at(i, off) === 2,
  };
}

const isElement = (step: string) =>
  /^\S+ (?:Detached )?(?:<|HTML|SVG|Text|InternalNode|Comment|NodeList|DOMTokenList|CSSStyle)/.test(step);

const [beforeFile, afterFile] = positionals;
if (!beforeFile) {
  console.error("usage: bun scripts/ui-bench-heap.ts <before.heapsnapshot> [<after.heapsnapshot>]");
  process.exit(2);
}
const before = read(beforeFile);
const kindsBefore = before.kinds;
const after = afterFile ? read(afterFile) : before;

if (afterFile && !flags.of) {
  console.log("More of these in the second:");
  const grew = [...after.kinds]
    .map(([k, v]) => ({
      k,
      n: v.n - (kindsBefore.get(k)?.n ?? 0),
      size: v.size - (kindsBefore.get(k)?.size ?? 0),
      now: v.n,
    }))
    .filter((g) => g.n > 0)
    .sort((a, b) => b.size - a.size)
    .slice(0, TOP);
  for (const g of grew) console.log(`  +${g.n} (${g.now}) ${Math.round(g.size / 1024)} KB  ${g.k}`);
}

const groups = new Map<string, { n: number; example: string }>();
let total = 0;
for (let i = 0; i < after.count; i++) {
  if (flags.of ? after.nameOf(i) !== flags.of : !after.gone(i)) continue;
  total++;
  if (!after.reached(i)) continue;
  const way = after.way(i);
  // Up to the first element that is gone: what comes after it hangs from it.
  const cut = way.findIndex((s) =>
    flags.of ? s.endsWith(` ${flags.of}`) : / Detached /.test(` ${s}`) || isElement(s),
  );
  const holders = way.slice(0, cut < 0 ? way.length : cut + 1);
  const key = holders
    .slice(-7)
    .join("\n      ")
    .replace(/\d{3,}/g, "#");
  // From the root the first steps, and the last ones: a page's own tree lies between.
  const shown =
    holders.length > 22 ? [...holders.slice(0, 7), `… ${holders.length - 19} more`, ...holders.slice(-12)] : holders;
  const g = groups.get(key) ?? { n: 0, example: shown.join("\n      ") };
  groups.set(key, g);
  g.n++;
}
console.log(`\n${total} ${flags.of ?? "elements off the page"}, by what holds them:`);
for (const [, g] of [...groups].sort((a, b) => b[1].n - a[1].n).slice(0, TOP))
  console.log(`\n  ${g.n}\n      ${g.example}`);
