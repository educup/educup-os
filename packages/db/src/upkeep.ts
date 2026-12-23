import { sql } from "drizzle-orm";
import { type Database, rowsOf } from "./client";

/**
 * What a Postgres server does for its tables by itself (autovacuum) and the built-in database never does: PGlite is one
 * process with nothing behind it. Every statement here holds the one connection everything shares, so each is kept
 * short, one table at a time, and others run between two of them (ADR 0060).
 */

/** Below this many pages (32 KB) a table costs little to read whole, and holds little to take back. */
const FROM_PAGES = 4;
/** What one vacuum may take while someone may be waiting, going by the pages this machine went through before. */
const STEP_MS = 40;
/** Pages a millisecond, until measured here: 12 to 25 on a small server. */
const FIRST_SPEED = 15;
/** Written to the log since the last round for another to be due. Old copies of rows come with writes, and only so. */
const ROUND_BYTES = 4 * 1024 * 1024;
/** Rows read of each table for its statistics are 300 times this: Postgres's own 100 held a big table for 140 ms. */
const STATISTICS_TARGET = 10;

interface Table {
  name: string;
  /** Pages now, and as the last vacuum or analyze left them; `clean`: those a vacuum has nothing to do in. */
  pages: number;
  known: number;
  clean: number;
  toastPages: number;
  toastClean: number;
  looked: boolean;
}

/** Tables sized in one statement: Postgres opens each one, and all 300 the first time took 90 ms. */
const SIZED_AT_ONCE = 40;

async function tablesOf(db: Database): Promise<Table[]> {
  const ids = rowsOf<{ id: string }>(
    await db.execute(sql`select oid::text as id from pg_class
      where relkind = 'r' and relnamespace = 'public'::regnamespace order by relname`),
  ).map((r) => r.id);
  const tables: Table[] = [];
  for (let i = 0; i < ids.length; i += SIZED_AT_ONCE) {
    const some = `{${ids.slice(i, i + SIZED_AT_ONCE).join(",")}}`;
    const rows = rowsOf<{ [K in keyof Table]: unknown }>(
      await db.execute(sql`
        select format('%I.%I', 'public', c.relname) as name, c.relpages as known, c.relallvisible as clean,
          c.reltuples >= 0 as looked, pg_relation_size(c.oid) / current_setting('block_size')::int as pages,
          coalesce(pg_relation_size(t.oid) / current_setting('block_size')::int, 0) as "toastPages",
          coalesce(t.relallvisible, 0) as "toastClean"
        from pg_class c left join pg_class t on t.oid = c.reltoastrelid
        where c.oid = any(${some}::oid[]) order by c.relname`),
    );
    for (const r of rows) {
      tables.push({
        name: String(r.name),
        pages: Number(r.pages),
        known: Number(r.known),
        clean: Number(r.clean),
        toastPages: Number(r.toastPages),
        toastClean: Number(r.toastClean),
        looked: r.looked === true,
      });
    }
  }
  return tables;
}

/**
 * The columns the planner compares a value with. Not JSON, long searches' words or vectors: it asks nothing of their
 * statistics, and they (and an index on an expression, left out where columns are named) were most of the time.
 */
async function measuredColumns(db: Database, table: string): Promise<string> {
  const [row] = rowsOf<{ list: string | null }>(
    await db.execute(sql`select string_agg(format('%I', attname), ', ' order by attnum) as list from pg_attribute
      where attrelid = ${table}::regclass and attnum > 0 and not attisdropped
        and format_type(atttypid, null) not in ('json', 'jsonb', 'tsvector', 'vector')`),
  );
  return row?.list ? ` (${row.list})` : "";
}

/** The upkeep of one built-in database, for as long as its process runs. */
export function tableUpkeep(db: Database) {
  /** Each table's pages when its statistics were last taken here (a vacuum moves the ones Postgres keeps). */
  const measured = new Map<string, number>();
  /** Where the log was at the last round; null before the first. */
  let from: number | null = null;
  let waiting = false;
  let speed = FIRST_SPEED;
  return {
    /**
     * Tells the planner what the tables hold: it took every one for nearly empty for good, and read a busy workspace's
     * threads in 700 ms where 60 do. PGlite counts no changed rows, so a table is due when it was never looked at or
     * grew by a fifth since; `all` looks at every one again. Returns the tables it looked at.
     */
    async analyze(all = false): Promise<string[]> {
      const due: Table[] = [];
      for (const t of await tablesOf(db)) {
        const before = measured.get(t.name) ?? t.known;
        measured.set(t.name, before);
        if (t.pages >= FROM_PAGES && (all || !t.looked || t.pages >= 1.2 * before)) due.push(t);
      }
      if (due.length > 0) await db.execute(sql.raw(`set default_statistics_target = ${STATISTICS_TARGET}`));
      for (const t of due) {
        await db.execute(sql.raw(`analyze ${t.name}${await measuredColumns(db, t.name)}`));
        measured.set(t.name, t.pages);
      }
      return due.map((t) => t.name);
    },

    /**
     * Gives back the room of rows deleted or written again since: without it a file only grows, by a run's whole
     * transcript at each of its steps. PGlite counts no such rows and a file whose room is used again stops growing,
     * so a round is due by what was written. A table that has more to visit than a step may take (the first time on an
     * older database) waits for `quiet`: nobody there to hold up. Returns what it went through.
     */
    async reclaim(quiet: boolean): Promise<string[]> {
      const [log] = rowsOf<{ at: string }>(
        await db.execute(sql`select (pg_current_wal_insert_lsn() - '0/0'::pg_lsn)::text as at`),
      );
      const at = Number(log?.at ?? 0);
      if (from !== null && at - from < ROUND_BYTES && !(quiet && waiting)) return [];
      from = at;
      waiting = false;
      const done: string[] = [];
      for (const t of await tablesOf(db)) {
        const parts = [
          { what: t.name, only: "process_toast false", pages: t.pages, clean: t.clean },
          // Long values (a transcript, a document) are kept apart from their rows: a table of its own to Postgres.
          { what: `${t.name} (long values)`, only: "process_main false", pages: t.toastPages, clean: t.toastClean },
        ];
        for (const part of parts) {
          if (part.pages < FROM_PAGES) continue;
          const toVisit = part.pages - part.clean;
          if (toVisit > STEP_MS * speed && !quiet) {
            waiting = true;
            continue;
          }
          const started = performance.now();
          await db.execute(sql.raw(`vacuum (${part.only}) ${t.name}`));
          // Few pages say more of the statement than of the machine.
          if (toVisit >= 200) speed = speed * 0.7 + (toVisit / (performance.now() - started)) * 0.3;
          done.push(part.what);
        }
      }
      return done;
    },

    /** Whether something waits for nobody to be there. */
    waits: () => waiting,
  };
}
