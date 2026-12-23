import type postgres from "postgres";

/**
 * Reads whose plan Postgres keeps (ADR 0329). Drizzle sends every statement unnamed, so Postgres plans it from scratch
 * on every call, and most of what the apps read is a long statement full of permission checks over few rows: planning
 * was 95% of the database's time on a busy workspace's screens (22 ms to plan the threads list, 4 to run it).
 *
 * A named statement's plan stays with its connection, so on the whole pool each one would be planned anew on every
 * connection, six times each before Postgres trusts a general plan, and kept on all of them, in memory. So the reads
 * this process keeps sending go through a few connections of their own (the lanes), as named statements, and everything
 * else through the pool as before. Postgres still chooses by itself between the general plan and one made for the
 * values (`plan_cache_mode` stays `auto`), and plans again when a table or its statistics change.
 */

/** Connections for reads whose plan is kept, out of the pool's own maximum. */
export const LANE_CONNECTIONS = 4;
/** Below this pool there are none: a script's, or a server told to use few connections. */
export const LANE_MIN_POOL = 10;
/** Postgres looks at a named statement's general plan from its sixth run on a connection. */
const WARM_RUNS = 6;
/** The reads before one on its lane are to take no longer than this, going by what each took: less than planning it again. */
const MAX_WAIT_MS = 25;
/** What a read is taken to need until it has run. */
const FIRST_GUESS_MS = 5;

export interface KeptPlansOptions {
  /** Sent this many times lately, a read is worth keeping. */
  sightings?: number;
  /** Shorter statements plan in next to nothing: they stay on the pool. */
  minLength?: number;
  /** One that runs longer than this isn't slow for its plan, and would hold up the others of its lane: not kept. */
  slowMs?: number;
  /** Reads kept at once, at most: a plan stays in its connection's memory (20 KB to 1 MB, by its length). */
  max?: number;
  /** Reads remembered while they aren't kept yet. */
  remembered?: number;
  /** How often the kept ones are chosen again, so what is no longer sent makes room. */
  renewMs?: number;
}

/** A read and nothing else: no lock taken, nothing written, no session state touched. */
const READ = /^\s*(?:select|with)\b/i;
const NOT_A_READ =
  /\b(?:insert\s+into|update\s+(?:only\s+)?"?\w|delete\s+from|merge\s+into|for\s+(?:no\s+key\s+)?update|for\s+(?:key\s+)?share|pg_\w*advisory\w*|pg_notify|nextval|setval|set_config)\b/i;

/**
 * Which statements this process sends often enough to keep, by their text. The same words with another number of
 * values (`in ($1, $2)`) are another statement to Postgres: such ones rarely come back, so they are rarely kept.
 */
export function keptPlanChooser(options: KeptPlansOptions = {}, now: () => number = Date.now) {
  const { sightings = 3, minLength = 100, slowMs = 100, max = 300, remembered = 1000, renewMs = 60 * 60_000 } = options;
  /** The kept ones, each with how long it runs (ms), the latest runs weighing most. */
  const kept = new Map<string, number>();
  const slow = new Set<string>();
  const seen = new Map<string, number>();
  let renewed = now();
  return {
    keeps(text: string): boolean {
      if (text.length < minLength) return false;
      if (now() - renewed > renewMs) {
        kept.clear();
        slow.clear();
        renewed = now();
      }
      if (kept.has(text)) return true;
      if (slow.has(text)) return false;
      const times = (seen.get(text) ?? 0) + 1;
      seen.delete(text);
      if (times < sightings || kept.size + slow.size >= max || !READ.test(text) || NOT_A_READ.test(text)) {
        // The one sent longest ago makes room.
        if (seen.size >= remembered) seen.delete(seen.keys().next().value as string);
        seen.set(text, times);
        return false;
      }
      kept.set(text, FIRST_GUESS_MS);
      return true;
    },
    /** How long a kept one takes. */
    takes: (text: string) => kept.get(text) ?? FIRST_GUESS_MS,
    /** A kept one ran for `ms`. */
    ran(text: string, ms: number) {
      const before = kept.get(text);
      if (before === undefined) return;
      const takes = before * 0.8 + ms * 0.2;
      if (takes <= slowMs) kept.set(text, takes);
      else if (kept.delete(text)) slow.add(text);
    },
  };
}

interface Lane {
  sql: postgres.Sql;
  /** What the reads on it are to take: the one running and those behind it. */
  busyMs: number;
  /** How many those are. */
  waiting: number;
  /** When its last one ended: the next one's start, if it was already waiting. */
  ended: number;
  sent: Map<string, number>;
}

/**
 * The lane that ran this read most, so its plan is there after a few runs and stays, with the shortest wait;
 * none when the wait is long on each.
 */
function laneFor(lanes: readonly Lane[], text: string): Lane | null {
  let best: Lane | null = null;
  let bestRuns = 0;
  for (const lane of lanes) {
    if (lane.busyMs > MAX_WAIT_MS) continue;
    const runs = Math.min(lane.sent.get(text) ?? 0, WARM_RUNS);
    if (!best || runs > bestRuns || (runs === bestRuns && lane.busyMs < best.busyMs)) {
      best = lane;
      bestRuns = runs;
    }
  }
  return best;
}

/**
 * `client` as Drizzle uses it, its repeated reads sent through `connections` (see above), each a client of one
 * connection. With a long wait on every lane, a read takes the pool. A transaction's statements stay on the transaction's
 * connection: `begin` hands Drizzle a client of its own.
 */
export function withKeptPlans(
  client: postgres.Sql,
  connections: readonly postgres.Sql[],
  options?: KeptPlansOptions,
): postgres.Sql {
  const chooser = keptPlanChooser(options);
  const lanes = connections.map((sql): Lane => ({ sql, busyMs: 0, waiting: 0, ended: 0, sent: new Map() }));
  const unsafe: postgres.Sql["unsafe"] = (text, args, settings) => {
    const lane = args?.length && chooser.keeps(text) ? laneFor(lanes, text) : null;
    if (!lane) return client.unsafe(text, args, settings);
    // Its connection ends within the hour (postgres.js's `max_lifetime`) and its plans with it: counted again then.
    if (lane.sent.size > 1000) lane.sent.clear();
    lane.sent.set(text, (lane.sent.get(text) ?? 0) + 1);
    const takes = chooser.takes(text);
    lane.busyMs += takes;
    lane.waiting += 1;
    const asked = performance.now();
    const query = lane.sql.unsafe(text, args, { ...settings, prepare: true });
    const done = () => {
      const now = performance.now();
      chooser.ran(text, now - Math.max(asked, lane.ended));
      lane.ended = now;
      lane.waiting -= 1;
      // None left is no wait at all: fractions added and taken away don't come back to 0 by themselves.
      lane.busyMs = lane.waiting === 0 ? 0 : Math.max(0, lane.busyMs - takes);
    };
    // Sent now, and counted by its own promise: Drizzle awaits this same query, its rows' shape already asked for.
    query.then(done, done);
    return query as never;
  };
  return new Proxy(client, {
    get: (target, key) => (key === "unsafe" ? unsafe : Reflect.get(target, key, target)),
  });
}
