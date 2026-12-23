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
/** Connections for writes whose plan is kept, out of the pool's own maximum too, and the least pool that has them. */
export const WRITE_LANE_CONNECTIONS = 2;
export const WRITE_LANE_MIN_POOL = 16;
/** Postgres looks at a named statement's general plan from its sixth run on a connection. */
const WARM_RUNS = 6;
/**
 * The reads before one on its lane are to take no longer than this, going by what each took. Longer than planning one
 * takes by itself: the lanes only fill when many people ask at once, and planning in the pool then takes the processor
 * from all of them (the channel check, 10,000 characters, was half of the database's work with 50 opening at once).
 */
const MAX_WAIT_MS = 100;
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
  /** The kept ones' text in all, in characters: a plan takes 110 to 160 bytes of each connection per character. */
  maxLength?: number;
}

/** A read and nothing else: no lock taken, nothing written, no session state touched. */
const READ = /^\s*(?:select|with)\b/i;
const NOT_A_READ =
  /\b(?:insert\s+into|update\s+(?:only\s+)?"?\w|delete\s+from|merge\s+into|for\s+(?:no\s+key\s+)?update|for\s+(?:key\s+)?share|pg_\w*advisory\w*|pg_notify|nextval|setval|set_config)\b/i;

/**
 * A write whole in itself. Not one that leaves something on its session (a setting, a lock held past the statement, a
 * temporary table): it goes to a connection of its own, where whoever sent it would not find it.
 */
const WRITE = /^\s*(?:insert\s+into|update|delete\s+from|with)\b/i;
const NOT_A_WRITE = /\b(?:set_config|pg_(?:try_)?advisory_(?:lock|unlock)\w*|currval|lastval|create\s+temp\w*)\b/i;
const isRead = (text: string) => READ.test(text) && !NOT_A_READ.test(text);
const isWrite = (text: string) => WRITE.test(text) && !isRead(text) && !NOT_A_WRITE.test(text);

/** Writes: only the long ones, whose plan costs far more than running them, and only a few, as those plans are big. */
export const KEPT_WRITES: KeptPlansOptions = { minLength: 1500, max: 60, maxLength: 250_000 };
/**
 * With no kept write ended for this long, the lanes are held up (a lock): the ones waiting go to the pool. A lane of
 * reads whose first one runs this long gets no more until it ends.
 */
const STUCK_MS = 50;

/**
 * Which statements this process sends often enough to keep, by their text. The same words with another number of
 * values (`in ($1, $2)`) are another statement to Postgres: such ones rarely come back, so they are rarely kept.
 */
export function keptPlanChooser(
  options: KeptPlansOptions = {},
  now: () => number = Date.now,
  fits: (text: string) => boolean = isRead,
) {
  const { sightings = 3, minLength = 100, slowMs = 100, max = 300, remembered = 1000, renewMs = 60 * 60_000 } = options;
  const { maxLength = Number.POSITIVE_INFINITY } = options;
  let length = 0;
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
        length = 0;
        renewed = now();
      }
      if (kept.has(text)) return true;
      if (slow.has(text)) return false;
      const times = (seen.get(text) ?? 0) + 1;
      seen.delete(text);
      const full = kept.size + slow.size >= max || length + text.length > maxLength;
      if (times < sightings || full || !fits(text)) {
        // The one sent longest ago makes room.
        if (seen.size >= remembered) seen.delete(seen.keys().next().value as string);
        seen.set(text, times);
        return false;
      }
      kept.set(text, FIRST_GUESS_MS);
      length += text.length;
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
  /** When it last took a read with none before it, or ended one: long ago with some waiting, its first one is stuck. */
  moved: number;
  sent: Map<string, number>;
}

/**
 * The lane that ran this read most, so its plan is there after a few runs and stays, with the shortest wait;
 * none when the wait is long on each.
 */
function laneFor(lanes: readonly Lane[], text: string, now: number): Lane | null {
  let best: Lane | null = null;
  let bestRuns = 0;
  for (const lane of lanes) {
    if (lane.busyMs > MAX_WAIT_MS || (lane.waiting > 0 && now - lane.moved > STUCK_MS)) continue;
    const runs = Math.min(lane.sent.get(text) ?? 0, WARM_RUNS);
    if (!best || runs > bestRuns || (runs === bestRuns && lane.busyMs < best.busyMs)) {
      best = lane;
      bestRuns = runs;
    }
  }
  return best;
}

/** As postgres.js's own query is to Drizzle: something to await, its rows as arrays when `values` is asked for. */
class WaitingQuery {
  private rows = false;
  private sent: Promise<unknown> | null = null;
  constructor(private readonly send: (rows: boolean) => Promise<unknown>) {}
  values() {
    this.rows = true;
    return this;
  }
  // biome-ignore lint/suspicious/noThenProperty: awaited in place of a postgres.js query, which is sent once awaited.
  then(done?: (value: unknown) => unknown, failed?: (error: unknown) => unknown) {
    this.sent ??= this.send(this.rows);
    return this.sent.then(done, failed);
  }
  catch(failed: (error: unknown) => unknown) {
    return this.then(undefined, failed);
  }
  finally(done: () => void) {
    this.sent ??= this.send(this.rows);
    return this.sent.finally(done);
  }
}

/**
 * Repeated writes that stand alone (no transaction around them), their plan kept as the reads' are. A connection runs
 * one at a time and the next waits here, not behind it there: a write may wait for a lock, and one already sent after it
 * would wait too, even when the lock's holder is waiting for that very one. While the lanes move, waiting is far
 * shorter than planning again; when none ends for `STUCK_MS`, whatever waits goes to the pool, planned as before.
 */
export function keptWrites(client: postgres.Sql, connections: readonly postgres.Sql[], options = KEPT_WRITES) {
  type Settings = Parameters<postgres.Sql["unsafe"]>[2];
  type Args = Parameters<postgres.Sql["unsafe"]>[1];
  const chooser = keptPlanChooser(options, Date.now, isWrite);
  const lanes = connections.map((sql) => ({ sql, busy: false, sent: new Map<string, number>() }));
  const queue: { text: string; run: (on: postgres.Sql, kept: boolean) => Promise<unknown> }[] = [];
  let watch: ReturnType<typeof setTimeout> | null = null;
  const look = () => {
    if (watch) clearTimeout(watch);
    watch = null;
    if (queue.length === 0) return;
    watch = setTimeout(() => {
      watch = null;
      for (const waiting of queue.splice(0)) void waiting.run(client, false);
    }, STUCK_MS);
  };
  const next = () => {
    while (queue.length > 0) {
      const text = queue[0]?.text ?? "";
      const free = lanes.filter((l) => !l.busy);
      const lane = free.sort((a, b) => (b.sent.get(text) ?? 0) - (a.sent.get(text) ?? 0))[0];
      if (!lane) return;
      const taken = queue.shift();
      if (lane.sent.size > 1000) lane.sent.clear();
      lane.sent.set(text, Math.min(WARM_RUNS, (lane.sent.get(text) ?? 0) + 1));
      lane.busy = true;
      const started = performance.now();
      void taken?.run(lane.sql, true).then(() => {
        chooser.ran(text, performance.now() - started);
        lane.busy = false;
        next();
        look();
      });
    }
  };
  /** The write as a query to await, or null when it isn't one to keep. */
  return (text: string, args: Args, settings: Settings): WaitingQuery | null => {
    if (lanes.length === 0 || !args?.length || !chooser.keeps(text)) return null;
    return new WaitingQuery((rows) => {
      const answer = Promise.withResolvers<unknown>();
      queue.push({
        text,
        run: async (on, kept) => {
          try {
            const query = on.unsafe(text, args, kept ? { ...settings, prepare: true } : settings);
            answer.resolve(await (rows ? query.values() : query));
          } catch (error) {
            answer.reject(error);
          }
        },
      });
      next();
      if (!watch) look();
      return answer.promise;
    });
  };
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
  writeConnections: readonly postgres.Sql[] = [],
  writeOptions?: KeptPlansOptions,
): postgres.Sql {
  const writes = keptWrites(client, writeConnections, writeOptions);
  const chooser = keptPlanChooser(options);
  const lanes = connections.map((sql): Lane => ({ sql, busyMs: 0, waiting: 0, ended: 0, moved: 0, sent: new Map() }));
  const unsafe: postgres.Sql["unsafe"] = (text, args, settings) => {
    const lane = args?.length && chooser.keeps(text) ? laneFor(lanes, text, performance.now()) : null;
    if (!lane) return (writes(text, args, settings) as never) ?? client.unsafe(text, args, settings);
    // Its connection ends within the hour (postgres.js's `max_lifetime`) and its plans with it: counted again then.
    if (lane.sent.size > 1000) lane.sent.clear();
    lane.sent.set(text, (lane.sent.get(text) ?? 0) + 1);
    const takes = chooser.takes(text);
    lane.busyMs += takes;
    lane.waiting += 1;
    const asked = performance.now();
    if (lane.waiting === 1) lane.moved = asked;
    const query = lane.sql.unsafe(text, args, { ...settings, prepare: true });
    const done = () => {
      const now = performance.now();
      chooser.ran(text, now - Math.max(asked, lane.ended));
      lane.ended = now;
      lane.moved = now;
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
