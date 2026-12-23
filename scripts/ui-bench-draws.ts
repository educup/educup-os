/**
 * What a step of ui-bench.ts drew (`--draws`): React's own hook for its developer tools hears every commit, and here it
 * counts the components each one rendered, by the source they are written in. It costs time: read `work` without it.
 */
import { existsSync, readFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { join } from "node:path";

type Send = <T>(method: string, params?: object) => Promise<T>;

/** Runs in the page before the app: a tree walked at each commit, only where something changed. */
export const COUNT_DRAWS = `(() => {
  const rows = new Map(), list = [];
  const draws = window.__draws = { list, commits: 0, reset() { rows.clear(); list.length = 0; draws.commits = 0; } };
  const visit = (f) => {
    for (; f; f = f.sibling) {
      const was = f.alternate, type = f.type;
      const fn = typeof type === "function" ? type : type && (type.render || (type.type && (type.type.render || type.type)));
      if (typeof fn === "function" && f.flags & 1) {
        let row = rows.get(fn);
        if (!row) { row = { fn, n: 0, made: 0 }; rows.set(fn, row); list.push(row); }
        row.n++;
        if (!was) row.made++;
      }
      if (f.child && (!was || was.child !== f.child)) visit(f.child);
    }
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true, renderers: new Map(), inject: () => 1, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
    onCommitFiberRoot(_id, root) { draws.commits++; visit(root.current); },
  };
})()`;

/** The components a step drew the most, as "draws, of them new, name file:line". */
export async function namedDraws(send: Send, urls: Map<string, string>, dist: string, top = 40): Promise<string[]> {
  const value = async <T>(expression: string) =>
    (await send<{ result: { value: T } }>("Runtime.evaluate", { expression, returnByValue: true })).result.value;
  const commits = await value<number>("window.__draws.commits");
  const rows = await value<{ n: number; made: number }[]>("window.__draws.list.map(({ n, made }) => ({ n, made }))");
  const maps = new Map<string, SourceMap | null>();
  const total = rows.reduce((n, r) => n + r.n, 0);
  const lines = [`${total} draws in ${commits} commits`];
  const most = rows.map((r, i) => ({ ...r, i })).sort((a, b) => b.n - a.n);
  for (const { n, made, i } of most.slice(0, top)) {
    const { result } = await send<{ result: { objectId: string } }>("Runtime.evaluate", {
      expression: `window.__draws.list[${i}].fn`,
    });
    const { internalProperties } = await send<{
      internalProperties?: {
        name: string;
        value?: { value: { scriptId: string; lineNumber: number; columnNumber: number } };
      }[];
    }>("Runtime.getProperties", { objectId: result.objectId, ownProperties: true });
    const at = internalProperties?.find((p) => p.name === "[[FunctionLocation]]")?.value?.value;
    const file = (urls.get(at?.scriptId ?? "") ?? "").replace(/^https?:\/\/[^/]+\//, "").replace(/[?#].*$/, "");
    if (!maps.has(file)) {
      const path = join(dist, `${file}.map`);
      maps.set(file, existsSync(path) ? new SourceMap(JSON.parse(readFileSync(path, "utf8"))) : null);
    }
    const from = maps.get(file)?.findEntry(at?.lineNumber ?? 0, at?.columnNumber ?? 0) as
      | { name?: string; originalSource?: string; originalLine?: number }
      | undefined;
    const source = (from?.originalSource ?? file).replace(/^(\.\.\/)+/, "").replace(/^.*node_modules\//, "~");
    lines.push(`${n}  ${made}  ${from?.name ?? "?"} ${source}:${(from?.originalLine ?? 0) + 1}`);
  }
  return lines;
}
