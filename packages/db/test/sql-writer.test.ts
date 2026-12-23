import { describe, expect, test } from "bun:test";
import { and, desc, eq, exists, inArray, isNull, ne, or, Param, type SQL, StringChunk, sql } from "drizzle-orm";
import { alias, PgDialect, pgEnum, pgSchema, pgTable, pgView, text, unionAll } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "../src/schema";
import { sqlWriter } from "../src/sql-writer";

const dialect = new PgDialect({ casing: "snake_case" });
const fast = sqlWriter(dialect as never);
const qb = drizzle.mock({ casing: "snake_case" });
const { agents, channels, messages, organizationMembers, organizations, users } = schema;

/** What Drizzle writes, asked of the very same statement. */
function same(query: { getSQL(): SQL }) {
  const statement = query.getSQL();
  const drizzles = dialect.sqlToQuery(statement);
  expect(fast(statement)).toEqual(drizzles);
  // Twice: what the first writing kept changes nothing.
  expect(fast(statement)).toEqual(drizzles);
  return drizzles;
}

describe("a statement written once is what Drizzle writes", () => {
  test("a select with joins, an alias, a subquery, a list and an order", () => {
    const other = alias(users, "other");
    const latest = qb
      .select({ channelId: messages.channelId, at: sql<Date>`max(${messages.createdAt})`.as("at") })
      .from(messages)
      .where(and(eq(messages.orgId, "o1"), isNull(messages.deletedAt)))
      .groupBy(messages.channelId)
      .as("latest");
    const { sql: written, params } = same(
      qb
        .select({ id: channels.id, name: channels.name, at: latest.at, who: other.name })
        .from(channels)
        .leftJoin(latest, eq(latest.channelId, channels.id))
        .innerJoin(other, eq(other.id, channels.createdByUserId))
        .where(
          and(
            eq(channels.orgId, "o1"),
            or(ne(channels.visibility, "private"), inArray(channels.id, ["a", "b"])),
            exists(qb.select({ one: sql`1` }).from(agents).where(eq(agents.orgId, channels.orgId))),
          ),
        )
        .orderBy(desc(latest.at), channels.name)
        .limit(20)
        .offset(5),
    );
    expect(written).toContain('"channels"."created_by_user_id"');
    expect(params.length).toBeGreaterThan(5);
  });

  test("a with, a union and a single table's own columns", () => {
    const mine = qb
      .$with("mine")
      .as(
        qb
          .select({ orgId: organizationMembers.orgId })
          .from(organizationMembers)
          .where(eq(organizationMembers.userId, "u")),
      );
    same(qb.with(mine).select().from(mine).where(eq(mine.orgId, "o")));
    same(
      unionAll(
        qb.select({ id: users.id }).from(users).where(eq(users.id, "a")),
        qb.select({ id: agents.id }).from(agents).where(eq(agents.id, "b")),
      ).limit(3),
    );
    same(qb.select().from(organizations).where(eq(organizations.id, "o")));
  });

  test("raw pieces: values of every type, lists, nothing, inlined ones and names", () => {
    const when = new Date("2026-01-02T03:04:05Z");
    const inner = sql`${1} + ${"it's"}`;
    same(sql`select ${null}, ${undefined}, ${true}, ${12.5}, ${"a"}, ${when}, ${{ a: 1 }}, ${["x", 2, inner]}, ${[]}`);
    same(sql`select ${inner}, ${sql.identifier('a"b')}, ${sql.raw("now()")}, ${sql.empty()}`);
    same(sql`select ${sql`${"it's"} || ${null} || ${3} || ${false} || ${{ a: 1 }} || ${when}`.inlineParams()}, ${4}`);
    same(sql`select ${sql.join([sql`a`, sql`${1}`, sql`${2}`], sql`, `)}`);
    same(sql`select ${sql`1`.as("one")}, ${sql`2`.as(undefined as never)}, ${sql.placeholder("later")}`);
    same(sql`${new StringChunk(["a", "b"])} ${new Param(sql.placeholder("later"), messages.createdAt)}`);
    same(sql`${messages.meta} = ${new Param({ a: [1] }, messages.meta)} or ${new Param(null, messages.createdAt)}`);
    same(sql``);
  });

  test("tables, views, enums and aliases, in a schema of their own and in none", () => {
    const own = pgSchema("own");
    const table = own.table("things", { someName: text() });
    const kind = pgEnum("kind", ["a"]);
    const ownKind = own.enum("own_kind", ["a"]);
    const view = pgView("seen", { someName: text() }).as(sql`select 1`);
    const ownView = own.view("own_seen", { someName: text() }).as(sql`select 1`);
    const plain = pgTable("plain", { someName: text(), named: text("Given") });
    const other = alias(table, "t2");
    same(sql`${table} ${table.someName} ${other} ${other.someName} ${plain.named} ${plain.someName}`);
    same(sql`${view} ${ownView} ${alias(ownView, "v2")} ${sql`null`}::${kind} ${sql`null`}::${ownKind}`);
    same(sql`(${qb.select().from(plain)}) ${qb.select().from(table).as("sub")}`);
  });

  test("a value whose encoder answers with SQL", () => {
    const encoder = { mapToDriverValue: (v: unknown) => sql`lower(${v})` };
    expect(same(sql`select ${new Param("A", encoder)}, ${1}`).params).toEqual(["A", 1]);
  });
});
