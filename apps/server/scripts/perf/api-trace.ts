/**
 * Loaded before the server by the API bench (api-bench.ts, `bun --preload`): every answer says in its headers what it
 * cost the server. `x-bench` is a JSON object: `ms` in the server, `cpu` (the process's CPU, so only true while one
 * request runs at a time), `cpuAll` (the process's since its start), `write`
 * (writing its statements' text), `queries`, `db` (ms with at least one statement running) and `dbSum` (each statement's own
 * time, added up). A request with `x-bench-sql` gets its statements printed too, the slowest first, in the file
 * `BENCH_SQL` names.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";

interface Statement {
  text: string;
  params: unknown;
  from: number;
  to: number;
  rows: number;
}
const requests = new AsyncLocalStorage<Statement[]>();

// Drizzle belongs to `@agenteschat/db`: its classes come from there, the ones the server's own handle runs on.
const from = resolve(import.meta.dir, "../../../../packages/db/src");
type Prepared = {
  prototype: { execute: (...args: unknown[]) => Promise<unknown>; queryString: string; params: unknown };
};
const { PostgresJsPreparedQuery } = await import(Bun.resolveSync("drizzle-orm/postgres-js", from));
const { PglitePreparedQuery } = await import(Bun.resolveSync("drizzle-orm/pglite", from));
for (const { prototype } of [PostgresJsPreparedQuery, PglitePreparedQuery] as Prepared[]) {
  const execute = prototype.execute;
  prototype.execute = async function (this: Prepared["prototype"], ...args: unknown[]) {
    const mine = requests.getStore();
    if (!mine) return execute.apply(this, args);
    const statement: Statement = {
      text: this.queryString,
      params: this.params,
      from: performance.now(),
      to: 0,
      rows: 0,
    };
    mine.push(statement);
    try {
      const answer = await execute.apply(this, args);
      const rows = Array.isArray(answer) ? answer : (answer as { rows?: unknown[] } | null)?.rows;
      statement.rows = rows?.length ?? 0;
      return answer;
    } finally {
      statement.to = performance.now();
    }
  };
}

// What Drizzle takes to write each statement's text and gather its values: the server's own CPU, on every call.
const { PgDialect } = await import(Bun.resolveSync("drizzle-orm/pg-core", from));
const writing = new WeakMap<Statement[], number>();
const write = PgDialect.prototype.sqlToQuery;
PgDialect.prototype.sqlToQuery = function (...args: unknown[]) {
  const mine = requests.getStore();
  const started = performance.now();
  try {
    return write.apply(this, args);
  } finally {
    if (mine) writing.set(mine, (writing.get(mine) ?? 0) + performance.now() - started);
  }
};

/** How long at least one of them was running. */
function busy(statements: Statement[]) {
  let total = 0;
  let end = 0;
  for (const s of [...statements].sort((a, b) => a.from - b.from)) {
    total += Math.max(0, s.to - Math.max(s.from, end));
    end = Math.max(end, s.to);
  }
  return total;
}

const round = (n: number) => Math.round(n * 100) / 100;
const serve = Bun.serve.bind(Bun) as unknown as (options: Record<string, unknown>) => unknown;
type Fetch = (this: unknown, req: Request, server: unknown) => Response | undefined | Promise<Response | undefined>;
(Bun as unknown as { serve: unknown }).serve = (options: Record<string, unknown> & { fetch: Fetch }) => {
  const answer = options.fetch;
  const fetch: Fetch = function (req, server) {
    if (req.headers.get("upgrade")) return answer.call(this, req, server);
    const statements: Statement[] = [];
    return requests.run(statements, async () => {
      const started = performance.now();
      const cpu = process.cpuUsage();
      const res = await answer.call(this, req, server);
      if (!res) return res;
      const used = process.cpuUsage(cpu);
      const done = statements.filter((s) => s.to > 0);
      const cost = {
        ms: round(performance.now() - started),
        cpu: round((used.user + used.system) / 1000),
        cpuAll: round((cpu.user + cpu.system + used.user + used.system) / 1000),
        write: round(writing.get(statements) ?? 0),
        queries: statements.length,
        db: round(busy(done)),
        dbSum: round(done.reduce((n, s) => n + s.to - s.from, 0)),
      };
      if (req.headers.has("x-bench-sql") && process.env.BENCH_SQL) {
        const lines = done
          .sort((a, b) => b.to - b.from - (a.to - a.from))
          .map((s) => {
            const at = `+${round(s.from - started)}`;
            return `-- ${round(s.to - s.from)} ms, ${s.rows} rows, ${at}\n${s.text}\n-- ${JSON.stringify(s.params)}`;
          });
        const { pathname, search } = new URL(req.url);
        appendFileSync(
          process.env.BENCH_SQL,
          `\n==== ${pathname}${search} ${JSON.stringify(cost)}\n${lines.join("\n\n")}\n`,
        );
      }
      res.headers.set("x-bench", JSON.stringify(cost));
      return res;
    });
  };
  return serve({ ...options, fetch });
};
