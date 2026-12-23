import { Column, is, Name, Param, Placeholder, SQL, StringChunk, Subquery, Table, View } from "drizzle-orm";
import { isPgEnum, type PgDialect } from "drizzle-orm/pg-core";

/**
 * Drizzle's own writer of a statement's text, made to do each thing once (ADR 0331). Drizzle's copies its settings,
 * and joins the text and the values anew, at every piece of a statement, and asks of each piece up to a dozen times
 * what it is by walking its classes: on a statement of a few thousand pieces, as most lists the apps read are, that
 * was 43% of the server's CPU. This one walks the same pieces in the same order, adding to one text and one list.
 *
 * What it writes is what Drizzle writes, to the letter (`sql-writer.test.ts` compares them, piece by piece). Written for
 * the version of Drizzle `package.json` pins: a newer one is compared again by the same test.
 */

type Query = ReturnType<PgDialect["sqlToQuery"]>;
type Typing = NonNullable<Query["typings"]>[number];

type Kind =
  | "other"
  | "text"
  | "name"
  | "sql"
  | "table"
  | "column"
  | "view"
  | "param"
  | "placeholder"
  | "aliased"
  | "subquery";

// The order Drizzle asks in: the first that fits is what a piece is.
const KINDS = [
  [StringChunk, "text"],
  [Name, "name"],
  [SQL, "sql"],
  [Table, "table"],
  [Column, "column"],
  [View, "view"],
  [Param, "param"],
  [Placeholder, "placeholder"],
  [SQL.Aliased, "aliased"],
  [Subquery, "subquery"],
] as const satisfies readonly (readonly [unknown, Kind])[];

/** What the objects of a class are to Drizzle: asked once per class. */
const kinds = new WeakMap<object, Kind>();
function kindOf(piece: object): Kind {
  const cls = Object.getPrototypeOf(piece)?.constructor;
  if (!cls) return "other";
  let kind = kinds.get(cls);
  if (kind === undefined) {
    kind = KINDS.find(([type]) => is(piece, type as never))?.[1] ?? "other";
    kinds.set(cls, kind);
  }
  return kind;
}

/** What Drizzle keeps under names its types leave out. */
interface TableInternals {
  [key: symbol]: unknown;
}
const { Schema, Name: TableName } = (Table as unknown as { Symbol: { Schema: symbol; Name: symbol } }).Symbol;
const IsAlias = Symbol.for("drizzle:IsAlias");
const ViewConfig = Symbol.for("drizzle:ViewBaseConfig");

interface Dialect {
  casing: { getColumnCasing(column: Column): string };
  escapeName(name: string): string;
  escapeParam(index: number): string;
  escapeString(text: string): string;
  prepareTyping(encoder: unknown): Typing;
  sqlToQuery(query: SQL, invokeSource?: "indexes"): Query;
}

/** Writes `dialect`'s statements from here on. */
export function writeFast<D extends object>(db: D): D {
  const dialect = (db as unknown as { dialect: Dialect }).dialect;
  const drizzles = dialect.sqlToQuery.bind(dialect);
  // Asked for each column of each statement, and written as a new key every time; a column's name never changes.
  const { casing } = dialect;
  const nameOf = casing.getColumnCasing.bind(casing);
  const names = new WeakMap<object, string>();
  casing.getColumnCasing = (column) => {
    // An alias makes its columns anew each time: nothing to keep one by.
    if ((column.table as unknown as TableInternals)[IsAlias]) return nameOf(column);
    let name = names.get(column);
    if (name === undefined) {
      name = nameOf(column);
      names.set(column, name);
    }
    return name;
  };
  const write = sqlWriter(dialect);
  // An index's definition names its columns alone: only drizzle-kit asks for one.
  dialect.sqlToQuery = (query, source) => (source ? drizzles(query, source) : write(query));
  return db;
}

export function sqlWriter(dialect: Dialect): (query: SQL) => Query {
  /** `"table"."column"` of the schema's own columns, which never change; an alias makes new ones each time. */
  const columns = new WeakMap<object, string>();
  /** By the encoder's class, all it depends on. */
  const typings = new WeakMap<object, Typing>();

  const typingOf = (encoder: object) => {
    const cls = Object.getPrototypeOf(encoder)?.constructor ?? Object;
    let typing = typings.get(cls);
    if (typing === undefined) {
      typing = dialect.prepareTyping(encoder);
      typings.set(cls, typing);
    }
    return typing;
  };

  const tableText = (table: TableInternals) => {
    const schema = table[Schema] as string | undefined;
    const name = dialect.escapeName(table[TableName] as string);
    return schema === undefined || table[IsAlias] ? name : `${dialect.escapeName(schema)}.${name}`;
  };

  const columnText = (column: Column) => {
    const known = columns.get(column);
    if (known !== undefined) return known;
    const table = column.table as unknown as TableInternals;
    const text = `${tableText(table)}.${dialect.escapeName(dialect.casing.getColumnCasing(column))}`;
    if (!table[IsAlias]) columns.set(column, text);
    return text;
  };

  return (query) => {
    let text = "";
    const params: unknown[] = [];
    const types: Typing[] = [];

    const value = (param: unknown, typing: Typing) => {
      text += dialect.escapeParam(params.length);
      params.push(param);
      types.push(typing);
    };

    const pieces = (list: readonly unknown[], inline: boolean) => {
      for (let i = 0; i < list.length; i++) piece(list[i], inline);
    };

    const piece = (chunk: unknown, inline: boolean): void => {
      if (chunk === undefined) return;
      if (typeof chunk === "object" && chunk !== null) {
        if (Array.isArray(chunk)) {
          text += "(";
          for (let i = 0; i < chunk.length; i++) {
            if (i > 0) text += ", ";
            piece(chunk[i], inline);
          }
          text += ")";
          return;
        }
        switch (kindOf(chunk)) {
          case "text": {
            const words = (chunk as StringChunk).value;
            text += words.length === 1 ? words[0] : words.join("");
            return;
          }
          case "name":
            text += dialect.escapeName((chunk as Name).value);
            return;
          case "sql": {
            const inner = chunk as unknown as { queryChunks: unknown[]; shouldInlineParams: boolean };
            pieces(inner.queryChunks, inline || inner.shouldInlineParams);
            return;
          }
          case "table":
            text += tableText(chunk as TableInternals);
            return;
          case "column":
            text += columnText(chunk as Column);
            return;
          case "view": {
            const view = (chunk as TableInternals)[ViewConfig] as { schema?: string; name: string; isAlias: boolean };
            if (view.schema !== undefined && !view.isAlias) text += `${dialect.escapeName(view.schema)}.`;
            text += dialect.escapeName(view.name);
            return;
          }
          case "param": {
            const param = chunk as Param;
            if (typeof param.value === "object" && param.value !== null && is(param.value, Placeholder)) {
              value(param, "none");
              return;
            }
            const mapped = param.value === null ? null : param.encoder.mapToDriverValue(param.value);
            if (is(mapped, SQL)) piece(mapped, inline);
            else if (inline) text += literal(mapped);
            else value(mapped, typingOf(param.encoder));
            return;
          }
          case "placeholder":
            value(chunk, "none");
            return;
          case "aliased": {
            const { fieldAlias } = chunk as SQL.Aliased;
            if (fieldAlias !== undefined) {
              text += dialect.escapeName(fieldAlias);
              return;
            }
            break;
          }
          case "subquery": {
            const { _ } = chunk as Subquery & { _: { isWith: boolean; alias: string; sql: SQL } };
            if (_.isWith) {
              text += dialect.escapeName(_.alias);
              return;
            }
            text += "(";
            piece(_.sql, inline);
            text += `) ${dialect.escapeName(_.alias)}`;
            return;
          }
        }
      }
      if (isPgEnum(chunk)) {
        if (chunk.schema) text += `${dialect.escapeName(chunk.schema)}.`;
        text += dialect.escapeName(chunk.enumName);
        return;
      }
      const wrapper = chunk as { getSQL?: () => SQL; shouldOmitSQLParens?: () => boolean } | null;
      if (wrapper !== null && typeof wrapper.getSQL === "function") {
        const bare = wrapper.shouldOmitSQLParens?.();
        if (!bare) text += "(";
        piece(wrapper.getSQL(), inline);
        if (!bare) text += ")";
        return;
      }
      if (inline) text += literal(chunk);
      else value(chunk, "none");
    };

    const literal = (chunk: unknown): string => {
      if (chunk === null) return "null";
      if (typeof chunk === "number" || typeof chunk === "boolean") return chunk.toString();
      if (typeof chunk === "string") return dialect.escapeString(chunk);
      if (typeof chunk === "object") {
        const words = chunk.toString();
        return dialect.escapeString(words === "[object Object]" ? JSON.stringify(chunk) : words);
      }
      throw new Error(`Unexpected param value: ${chunk}`);
    };

    piece(query, false);
    return types.length > 0 ? { sql: text, params, typings: types } : { sql: text, params };
  };
}
