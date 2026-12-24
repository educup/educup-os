import { isIPv6 } from "node:net";
import { type Database, type Executor, eq, lt, schema, sql } from "@agenteschat/db";

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: Date;
}

/**
 * Throttling for our own endpoints (posting messages, WebSocket frames, password tries). Better Auth keeps its own
 * limiter per IP. A fixed window per key: in memory for one process (`createMemoryRateLimiter`), in Postgres where
 * several processes answer (`createPostgresRateLimiter`).
 */
export interface RateLimiter {
  /**
   * Takes one from the key's window. `on`: the transaction the caller holds. The count then goes on its connection (one
   * of the pool's would be a second, waited for while the first is held) and is kept only if it commits.
   */
  consume(key: string, rule: { limit: number; windowMs: number }, on?: Executor): Promise<RateLimitResult>;
  /** Gives back one take in the current window, or only in the window named by a previous take's resetAt. */
  release(key: string, resetAt?: Date): Promise<void>;
  /** The key's open window without taking from it: its count and when it ends; null when none is open. */
  peek(key: string): Promise<RateLimitWindow | null>;
  /** Ends the key's window now: its next take opens a fresh one (an admin's "Reset quota"). */
  reset(key: string): Promise<void>;
}

/** A key's open window, as `peek` reads it. The count goes on past the limit: refused takes count too. */
export interface RateLimitWindow {
  count: number;
  resetAt: Date;
}

/** Seconds until a rate limit's window opens again, at least 1. */
export const retryInSeconds = (resetAt: Date) => Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000));

/**
 * What a refusal past `rule` tells the caller, so it can wait the right time: which limit (`words`, as "120 in 1
 * min") and when its window opens again.
 */
export function limitHit(rule: { limit: number; windowMs: number }, resetAt: Date) {
  const retryAfter = retryInSeconds(resetAt);
  return {
    retryAfter,
    words: `${rule.limit} in ${rule.windowMs / 60_000} min`,
    data: {
      retry_after: retryAfter,
      limit: rule.limit,
      window_seconds: rule.windowMs / 1000,
      resets_at: resetAt.toISOString(),
    },
  };
}

/** Past this many keys, the in-memory limiter sweeps its ended windows, at most every `SWEEP_EVERY_MS`. */
const SWEEP_PAST = 50_000;
const SWEEP_EVERY_MS = 30_000;

export function createMemoryRateLimiter(now: () => number = Date.now): RateLimiter {
  const windows = new Map<string, { count: number; resetAt: number }>();
  let sweptAt = Number.NEGATIVE_INFINITY;
  return {
    async consume(key, rule) {
      const t = now();
      let w = windows.get(key);
      if (!w || w.resetAt <= t) {
        w = { count: 0, resetAt: t + rule.windowMs };
        windows.set(key, w);
      }
      w.count++;
      // Not at every take: while that many windows are still open, each sweep would scan them all for nothing.
      if (windows.size > SWEEP_PAST && t - sweptAt >= SWEEP_EVERY_MS) {
        sweptAt = t;
        for (const [k, v] of windows) if (v.resetAt <= t) windows.delete(k);
      }
      return {
        allowed: w.count <= rule.limit,
        remaining: Math.max(0, rule.limit - w.count),
        resetAt: new Date(w.resetAt),
      };
    },
    async release(key, resetAt) {
      const w = windows.get(key);
      if (w && w.resetAt > now() && w.count > 0 && (!resetAt || w.resetAt === resetAt.getTime())) w.count--;
    },
    async peek(key) {
      const w = windows.get(key);
      return w && w.resetAt > now() ? { count: w.count, resetAt: new Date(w.resetAt) } : null;
    },
    async reset(key) {
      windows.delete(key);
    },
  };
}

/** Keys of one socket's own frames: the socket lives in one process, which counts them alone, in memory. */
const SOCKET_KEY = /^(?:ws|ws-browser|typing):/;
/** How often expired windows are swept from `rate_limits`. */
const RATE_SWEEP_MS = 5 * 60_000;

/**
 * Limits counted in Postgres (`rate_limits`), one window per key across every server process: a limit stays the limit
 * however many processes answer. A socket's own frames (`SOCKET_KEY`) stay in `local`, never a write each. `stop` ends
 * the sweep (shutdown).
 */
export function createPostgresRateLimiter(
  db: Database,
  local: RateLimiter = createMemoryRateLimiter(),
): RateLimiter & { stop(): void } {
  const { rateLimits: rows } = schema;
  const sweep = setInterval(
    () =>
      void db
        .delete(rows)
        .where(lt(rows.resetAt, new Date()))
        .catch(() => {}),
    RATE_SWEEP_MS,
  );
  sweep.unref?.();
  return {
    async consume(key, rule, on = db) {
      if (SOCKET_KEY.test(key)) return local.consume(key, rule);
      const fresh = sql`${rows.resetAt} <= now()`;
      const [row] = await on
        .insert(rows)
        .values({ key, count: 1, resetAt: sql`now() + ${rule.windowMs} * interval '1 millisecond'` })
        .onConflictDoUpdate({
          target: rows.key,
          set: {
            count: sql`case when ${fresh} then 1 else ${rows.count} + 1 end`,
            resetAt: sql`case when ${fresh} then excluded.reset_at else ${rows.resetAt} end`,
          },
        })
        .returning({ count: rows.count, resetAt: rows.resetAt });
      const count = row?.count ?? 1;
      const resetAt = row?.resetAt ?? new Date(Date.now() + rule.windowMs);
      return { allowed: count <= rule.limit, remaining: Math.max(0, rule.limit - count), resetAt };
    },
    async release(key, resetAt) {
      if (SOCKET_KEY.test(key)) return local.release(key, resetAt);
      // Date carries milliseconds, whereas PostgreSQL's now() can retain microseconds.
      const sameWindow = resetAt
        ? sql`and date_trunc('milliseconds', ${rows.resetAt}) = ${resetAt.toISOString()}::timestamptz`
        : sql``;
      await db
        .update(rows)
        .set({ count: sql`${rows.count} - 1` })
        .where(sql`${rows.key} = ${key} and ${rows.resetAt} > now() and ${rows.count} > 0 ${sameWindow}`);
    },
    async peek(key) {
      if (SOCKET_KEY.test(key)) return local.peek(key);
      const [row] = await db
        .select({ count: rows.count, resetAt: rows.resetAt })
        .from(rows)
        .where(sql`${rows.key} = ${key} and ${rows.resetAt} > now()`);
      return row ?? null;
    },
    async reset(key) {
      if (SOCKET_KEY.test(key)) return local.reset(key);
      await db.delete(rows).where(eq(rows.key, key));
    },
    stop: () => clearInterval(sweep),
  };
}

/**
 * The part of an address a rate limit counts: an IPv4 address whole, an IPv6 one by its /64, which one customer
 * usually holds whole (each of its 2^64 addresses would get a fresh count otherwise), as Better Auth counts its own.
 */
export function limitIp(ip: string): string {
  const address = ip.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");
  if (!isIPv6(address)) return address;
  const [head = "", tail] = (address.split("%")[0] ?? "").toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  // An IPv4 tail (`64:ff9b::192.0.2.1`) takes two groups' room.
  const room = 8 - left.length - right.reduce((n, group) => n + (group.includes(".") ? 2 : 1), 0);
  const groups = tail === undefined ? left : [...left, ...Array<string>(room).fill("0"), ...right];
  return `${groups
    .slice(0, 4)
    .map((group) => Number.parseInt(group, 16).toString(16))
    .join(":")}::/64`;
}
