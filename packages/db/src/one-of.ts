import { type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

/** `values` as Postgres writes an array: each one quoted, so no value can end it or start another. */
const arrayText = (values: readonly string[]) => `{${values.map((v) => `"${v.replace(/["\\]/g, "\\$&")}"`).join(",")}}`;

/**
 * `column` is one of these values, as `inArray` says, with the whole list as one parameter. The statement then reads the
 * same however many there are: its plan can be kept (ADR 0329), where `in ($1, $2, …)` is another statement for every
 * length, planned again each time and sent in two round trips. For lists whose length is the data's (a page's messages,
 * their runs); a list written in the code stays with `inArray`.
 */
export const isOneOf = (column: PgColumn, values: readonly string[]): SQL =>
  sql`${column} = any(${arrayText(values)}::${sql.raw(column.getSQLType())}[])`;

/** An array column shares a value with these, the list as one parameter (`isOneOf`, for `arrayOverlaps`). */
export const sharesOneOf = (column: PgColumn, values: readonly string[]): SQL =>
  sql`${column} && ${arrayText(values)}::${sql.raw(column.getSQLType())}`;
