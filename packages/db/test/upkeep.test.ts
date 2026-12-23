import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDatabase, type DatabaseHandle, pgliteUrl, rowsOf, sql, tableUpkeep } from "../src";

/** The built-in database has no autovacuum: the server measures its tables and gives back the room of old rows. */

let folder: string;
let handle: DatabaseHandle;
beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "upkeep-"));
  handle = createDatabase({ url: pgliteUrl(join(folder, "db")), poolMax: 1 });
  await handle.ping();
  await handle.db.execute(sql`create table "Odd name" (id int primary key, word text not null)`);
  await handle.db.execute(sql`create table small (id int primary key)`);
  await handle.db.execute(sql`insert into small select g from generate_series(1, 20) g`);
  await handle.db.execute(sql`create table runs (id int primary key, transcript text)`);
});
afterEach(async () => {
  await handle.close();
  rmSync(folder, { recursive: true, force: true });
});

const fill = (from: number, to: number) =>
  handle.db.execute(
    sql`insert into "Odd name" select g, 'word ' || g from generate_series(${from}::int, ${to}::int) g`,
  );
const one = async (query: ReturnType<typeof sql>) =>
  Number(rowsOf<{ n: number }>(await handle.db.execute(query))[0]?.n);
const rowsBelieved = () => one(sql`select reltuples::int as n from pg_class where relname = 'Odd name'`);
const kept = () => one(sql`select pg_total_relation_size('runs')::int as n`);

/** A run's long text written again, as each step of an agent's does: random, so it can't be made small. */
const write = (times: number) =>
  handle.db.execute(
    sql`do ${sql.raw(`$$ begin for i in 1..${times} loop
    insert into runs values (1, (select string_agg(md5(random()::text), '') from generate_series(1, 3000)))
      on conflict (id) do update set transcript = excluded.transcript;
    commit; end loop; end $$`)}`,
  );

test("a table is looked at once it holds something, and again only once it grew by a fifth", async () => {
  const upkeep = tableUpkeep(handle.db);
  await upkeep.analyze();
  expect(await rowsBelieved()).toBe(-1);

  await fill(1, 5000);
  const first = await upkeep.analyze();
  expect(first).toContain('public."Odd name"');
  expect(first).not.toContain("public.small");
  expect(await rowsBelieved()).toBe(5000);

  expect(await upkeep.analyze()).toEqual([]);
  await fill(5001, 5500);
  // A vacuum moves what Postgres keeps of its size: the growth is still counted from the last look.
  await handle.db.execute(sql`vacuum "Odd name"`);
  expect(await upkeep.analyze()).toEqual([]);
  await fill(5501, 7000);
  expect(await upkeep.analyze()).toEqual(['public."Odd name"']);
  expect(await rowsBelieved()).toBe(7000);
  expect(await upkeep.analyze(true)).toEqual(['public."Odd name"']);
});

test("a table that indexes an expression is measured by its columns", async () => {
  await handle.db.execute(sql`create index on "Odd name" (lower(word))`);
  await fill(1, 5000);
  expect(await tableUpkeep(handle.db).analyze()).toEqual(['public."Odd name"']);
  expect(await rowsBelieved()).toBe(5000);
  expect(await one(sql`select count(*)::int as n from pg_stats where tablename = 'Odd name'`)).toBe(2);
});

test("a long text written again and again takes no more room than a few copies of it", async () => {
  const upkeep = tableUpkeep(handle.db);
  await upkeep.reclaim(false);
  let largest = 0;
  for (let i = 0; i < 30; i++) {
    await write(20);
    await upkeep.reclaim(false);
    largest = Math.max(largest, await kept());
  }
  // 600 copies of 100 KB, some 60 MB written: a round comes with every four.
  expect(largest).toBeLessThan(16 * 1024 * 1024);
  expect(upkeep.waits()).toBe(false);
}, 60_000);

test("a round comes with what was written, and the long one of an older database waits for nobody to be there", async () => {
  await write(400);
  const upkeep = tableUpkeep(handle.db);
  expect(await kept()).toBeGreaterThan(30 * 1024 * 1024);
  expect(await upkeep.reclaim(false)).not.toContain("public.runs (long values)");
  expect(upkeep.waits()).toBe(true);
  // Little written since: nothing to do while someone is there.
  expect(await upkeep.reclaim(false)).toEqual([]);
  expect(await upkeep.reclaim(true)).toContain("public.runs (long values)");
  expect(upkeep.waits()).toBe(false);
  expect(await upkeep.reclaim(true)).toEqual([]);
  // What it gave back is written over: the file stays as it is.
  const before = await kept();
  await write(20);
  expect(await kept()).toBeLessThan(before * 1.02);
  expect(await one(sql`select length(transcript) as n from runs`)).toBe(96_000);
}, 60_000);
