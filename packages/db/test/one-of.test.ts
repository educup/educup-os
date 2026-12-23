import { afterAll, beforeAll, expect, test } from "bun:test";
import { PgDialect, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { arrayOverlaps, type Database, inArray, isOneOf, type SQL, sharesOneOf, sql } from "../src";
import { createTestDatabase } from "./pglite";

/** A list as one parameter finds what `in (…)` finds, and its statement reads the same at any length. */

const things = pgTable("things", { id: uuid().primaryKey(), word: text().notNull(), words: text().array().notNull() });
const WORDS = ["plain", 'a "quoted" one', "back\\slash", "comma, brace {}", "NULL", "", "línea\nnueva", "it's"];
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await createTestDatabase());
  await db.execute(sql`create table things (id uuid primary key, word text not null, words text[] not null)`);
  await db.insert(things).values(WORDS.map((word, n) => ({ id: id(n), word, words: [word, `other ${n}`] })));
});
afterAll(() => close());

const found = async (where: SQL) =>
  (await db.select({ id: things.id }).from(things).where(where).orderBy(things.id)).map((r) => r.id);

test("every value is found, and nothing else", async () => {
  for (const [n, word] of WORDS.entries()) {
    expect(await found(isOneOf(things.word, [word, "none"]))).toEqual([id(n)]);
    expect(await found(sharesOneOf(things.words, [word]))).toEqual([id(n)]);
  }
  expect(await found(isOneOf(things.word, WORDS))).toEqual(await found(inArray(things.word, WORDS)));
  expect(await found(isOneOf(things.id, [id(1), id(3), id(3)]))).toEqual([id(1), id(3)]);
  expect(await found(sharesOneOf(things.words, WORDS))).toEqual(await found(arrayOverlaps(things.words, WORDS)));
  expect(await found(isOneOf(things.word, []))).toEqual([]);
  expect(await found(sharesOneOf(things.words, []))).toEqual([]);
});

test("the statement is the same for one value and for many", () => {
  const said = (list: string[]) => new PgDialect({ casing: "snake_case" }).sqlToQuery(isOneOf(things.id, list));
  expect(said([id(1)]).sql).toBe('"things"."id" = any($1::uuid[])');
  expect(said([id(1), id(2), id(3)]).sql).toBe(said([id(1)]).sql);
  expect(said([id(1), id(2)]).params).toHaveLength(1);
});
