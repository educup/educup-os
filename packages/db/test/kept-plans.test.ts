import { afterEach, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { createDatabase, type DatabaseHandle, rowsOf } from "../src/client";
import { keptPlanChooser, LANE_CONNECTIONS, LANE_MIN_POOL, withKeptPlans } from "../src/kept-plans";

test("a read is kept once it came back enough times, and never a write, a lock or a session's own setting", () => {
  const keep = keptPlanChooser({ sightings: 3, minLength: 0 }).keeps;
  expect([1, 2, 3, 4].map(() => keep("select a from t where b = $1"))).toEqual([false, false, true, true]);
  const never = [
    "insert into t (a) values ($1)",
    'update "t" set a = $1',
    "delete from t where a = $1",
    "with x as (insert into t (a) values ($1) returning a) select * from x",
    'with x as (update "t" set a = $1 returning a) select * from x',
    "with x as (delete from t where a = $1 returning a) select * from x",
    "select a from t where b = $1 for update",
    "select a from t where b = $1 for no key update skip locked",
    "select a from t where b = $1 for share",
    "select pg_try_advisory_lock($1)",
    "select set_config('a', $1, true)",
    "select nextval($1)",
    "savepoint s1",
  ];
  for (const text of never) for (let i = 0; i < 5; i++) expect(keep(text)).toBe(false);
  // Words that only look like a write.
  const read = `select "updated_at", "deleted_at" from t where "updated_by" = $1`;
  expect([1, 2, 3].map(() => keep(read))).toEqual([false, false, true]);
});

test("what is kept and what is remembered are bounded, and the kept ones are chosen again in time", () => {
  let now = 0;
  const keep = keptPlanChooser({ sightings: 2, minLength: 0, max: 2, remembered: 2, renewMs: 100 }, () => now).keeps;
  const twice = (text: string) => [keep(text), keep(text)].at(-1);
  expect(["select 1", "select 2", "select 3"].map(twice)).toEqual([true, true, false]);
  now = 101;
  expect(keep("select 1")).toBe(false);
  // Two others came since: the first of `select 5` is forgotten.
  for (const text of ["select 5", "select 6", "select 7", "select 5"]) expect(keep(text)).toBe(false);
});

test("a short read isn't kept, nor one slow to run, until they are chosen again", () => {
  let now = 0;
  const chooser = keptPlanChooser({ sightings: 1, minLength: 20, slowMs: 50, renewMs: 100 }, () => now);
  expect(chooser.keeps("select 1")).toBe(false);
  const long = "select a, b, c from t where d = $1";
  expect(chooser.keeps(long)).toBe(true);
  // One slow run (a busy moment) isn't a slow read.
  chooser.ran(long, 200);
  expect(chooser.keeps(long)).toBe(true);
  for (let i = 0; i < 3; i++) chooser.ran(long, 200);
  expect(chooser.keeps(long)).toBe(false);
  now = 101;
  expect(chooser.keeps(long)).toBe(true);
});

/** A client that records what it is sent; each answer waits for `finish`. */
function fake(name: string, log: string[]) {
  const waiting: (() => void)[] = [];
  const unsafe = (text: string, _args: unknown[], settings?: { prepare?: boolean }) => {
    log.push(`${name}${settings?.prepare ? " kept" : ""}: ${text}`);
    return new Promise<unknown[]>((resolve) => waiting.push(() => resolve([])));
  };
  return {
    sql: { unsafe } as unknown as postgres.Sql,
    finish: () => {
      for (const answer of waiting.splice(0)) answer();
    },
  };
}

test("a kept read goes to the lane that has its plan, waits there for a few, and else takes the pool", async () => {
  const log: string[] = [];
  const pool = fake("pool", log);
  const one = fake("one", log);
  const two = fake("two", log);
  const db = withKeptPlans(pool.sql, [one.sql, two.sql], { sightings: 1, minLength: 0 });
  const free = async () => {
    for (const c of [pool, one, two]) c.finish();
    await Bun.sleep(0);
  };
  const send = (...names: string[]) => {
    for (const n of names) void db.unsafe(`select ${n}, $1`, [1]);
    return log.splice(0).map((l) => l.replace("select ", "").replace(", $1", ""));
  };
  expect(send("a", "b", "c")).toEqual(["one kept: a", "two kept: b", "one kept: c"]);
  await free();
  // Back where each ran before, even behind another.
  expect(send("c", "a", "b")).toEqual(["one kept: c", "one kept: a", "two kept: b"]);
  await free();
  // Past a short wait, the other lane, then the pool: no read waits long.
  const many = send(..."a".repeat(100));
  const lanes = many.map((l) => l.split(/[ :]/)[0]);
  expect(lanes.filter((l, i) => l !== lanes[i - 1])).toEqual(["one", "two", "pool"]);
  await free();
  // Both lanes have its plan now: the one with the shorter wait.
  expect(send("a", "a", "a")).toEqual(["one kept: a", "two kept: a", expect.stringContaining("kept: a")]);
  await free();
  // With no values Postgres takes it as a plain command, and a write is never kept.
  void db.unsafe("select a", []);
  void db.unsafe("insert into t values ($1)", [1]);
  expect(log.splice(0)).toEqual(["pool: select a", "pool: insert into t values ($1)"]);
});

const URL_OF_NONE = "postgres://u:p@127.0.0.1:1/x";
let handle: DatabaseHandle | undefined;
afterEach(async () => {
  await handle?.close();
  handle = undefined;
});

test("the lanes come out of the pool's own connections; a small pool has none", async () => {
  // postgres.js connects on the first query: none is sent here.
  handle = createDatabase({ url: URL_OF_NONE, poolMax: 20 });
  expect(handle.client?.options.max).toBe(20 - LANE_CONNECTIONS);
  await handle.close();
  handle = createDatabase({ url: URL_OF_NONE, poolMax: LANE_MIN_POOL - 1 });
  expect(handle.client?.options.max).toBe(LANE_MIN_POOL - 1);
});

/** A real server only (`TEST_DATABASE_URL`): PGlite takes no named statements. */
const server = process.env.TEST_DATABASE_URL;

/** Past the length from which a read is kept. */
const LONG = `/* ${"-".repeat(600)} */`;

test.skipIf(!server)(
  "a kept read answers as an unnamed one, in a transaction too, and outlives a changed table",
  async () => {
    handle = createDatabase({ url: server as string, poolMax: 20 });
    const { db } = handle;
    const admin = postgres(server as string, { max: 1, onnotice: () => {} });
    try {
      await admin`drop table if exists kept_plans_test`;
      await admin`create table kept_plans_test (id int primary key, at timestamptz, tags text[], data jsonb)`;
      await admin`insert into kept_plans_test values (1, '2026-01-02T03:04:05.678Z', '{a,b}', '{"x": 1}'), (2, null, null, null)`;
      const at = new Date("2026-01-02T03:04:05.678Z");
      const read = (on: Pick<typeof db, "execute"> = db) =>
        on.execute(
          sql`select * from kept_plans_test where at = ${at} or id = ${2} or tags = ${"{z}"}::text[] order by id ${sql.raw(LONG)}`,
        );
      const first = [...rowsOf(await read())];
      for (let i = 0; i < 12; i++) expect([...rowsOf(await read())]).toEqual(first);
      await db.transaction(async (tx) => expect([...rowsOf(await read(tx))]).toEqual(first));
      const named = await admin`select count(*)::int as n from pg_stat_activity where application_name like '%:plans'`;
      expect(named[0]?.n).toBe(1);
      // The columns it was planned for are no longer the table's: planned again, not an error to whoever reads.
      await admin`alter table kept_plans_test add column more int default 7`;
      expect(rowsOf<{ more: number }>(await read()).map((r) => r.more)).toEqual([7, 7]);
    } finally {
      await admin`drop table if exists kept_plans_test`;
      await admin.end({ timeout: 5 });
    }
  },
);
