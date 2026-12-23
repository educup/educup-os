import { afterAll, beforeAll, expect, test } from "bun:test";
import { analyzeGrownTables, type Database, rowsOf, sql } from "../src";
import { createTestDatabase } from "./pglite";

/** The built-in database has no autovacuum: the server tells its planner what the tables hold. */

let db: Database;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, close } = await createTestDatabase());
  await db.execute(sql`create table "Odd name" (id int primary key, word text not null)`);
  await db.execute(sql`create table small (id int primary key)`);
  await db.execute(sql`insert into small select g from generate_series(1, 20) g`);
});
afterAll(() => close());

const fill = (from: number, to: number) =>
  db.execute(sql`insert into "Odd name" select g, 'word ' || g from generate_series(${from}::int, ${to}::int) g`);
const rowsBelieved = async () =>
  rowsOf<{ n: number }>(await db.execute(sql`select reltuples::int as n from pg_class where relname = 'Odd name'`))[0]
    ?.n;

test("a table is looked at once it holds something, and again only once it grew by a fifth", async () => {
  await analyzeGrownTables(db);
  expect(await rowsBelieved()).toBe(-1);

  await fill(1, 5000);
  const first = await analyzeGrownTables(db);
  expect(first).toContain('public."Odd name"');
  expect(first).not.toContain("public.small");
  expect(await rowsBelieved()).toBe(5000);

  expect(await analyzeGrownTables(db)).toEqual([]);
  await fill(5001, 5500);
  expect(await analyzeGrownTables(db)).toEqual([]);
  await fill(5501, 7000);
  expect(await analyzeGrownTables(db)).toEqual(['public."Odd name"']);
  expect(await rowsBelieved()).toBe(7000);
});
