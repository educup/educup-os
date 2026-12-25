import type { RateLimiter } from "@agenteschat/adapters";

/**
 * `/mcp`'s own limits per caller (ADR 0119 §8 and its addendum of 2026-12-21): an OAuth grant's, an external agent's
 * own token's (ADR 0281 §4). The server counts them under `mcp:m:<key>` and `mcp:t:<key>` (`mcpQuotaKeys`). The second
 * window is ten minutes, never a day: a burst past it waits minutes at most, where a day counted from its first call
 * could make it wait hours. How many calls it lets through is `mcpTenMinutes`.
 */
export const MCP_RATE = { minute: { limit: 120, windowMs: 60_000 } } as const;
const MCP_WINDOW_MS = 600_000;

/** A caller's ten-minute rule: the workspace's own number (`limits.ts`), else the server's. */
export const mcpTenMinutes = (workspace: number | null, server: number) => ({
  limit: workspace ?? server,
  windowMs: MCP_WINDOW_MS,
});

/** The rate limiter's keys of one `/mcp` caller: a grant's id, or `agent:<id>` for an external agent's own token. */
export const mcpQuotaKeys = (caller: string) => ({ minute: `mcp:m:${caller}`, tenMinutes: `mcp:t:${caller}` });

export type QuotaWindow = "minute" | "tenMinutes" | "day";

/** One limit as an admin reads it (ADR 0281 addendum of 2026-12-14): what it counts, how much is used, when it ends. */
export interface QuotaMeter {
  /** `requests`: calls to `/mcp` or the public API; `posts`: messages written. */
  what: "requests" | "posts";
  window: QuotaWindow;
  /** Takes in the open window, refused ones included, so at most `limit` is shown and `limited` says it's spent. */
  used: number;
  limit: number;
  limited: boolean;
  /** When the open window ends; null: none is open (nothing used since the last one ended). */
  resetsAt: string | null;
}

/** A rate-limiter key and the rule it is counted under, named for the screen. */
export interface QuotaKey {
  key: string;
  what: QuotaMeter["what"];
  window: QuotaWindow;
  limit: number;
}

/** Reads each key's open window without taking from it (`RateLimiter.peek`). */
export async function readQuota(limiter: RateLimiter, list: readonly QuotaKey[]): Promise<QuotaMeter[]> {
  return Promise.all(
    list.map(async ({ key, what, window, limit }) => {
      const open = await limiter.peek(key);
      const count = open?.count ?? 0;
      return {
        what,
        window,
        used: Math.min(count, limit),
        limit,
        limited: count >= limit,
        resetsAt: open ? open.resetAt.toISOString() : null,
      };
    }),
  );
}

/** Ends every key's window: the caller starts again from zero in each. */
export async function resetQuota(limiter: RateLimiter, list: readonly QuotaKey[]) {
  for (const { key } of list) await limiter.reset(key);
}

/** The `/mcp` minute and ten-minute keys of one caller, as `QuotaKey`s; `tenMinutes` is `mcpTenMinutes`'s limit. */
export const mcpQuota = (caller: string, tenMinutes: number): QuotaKey[] => {
  const keys = mcpQuotaKeys(caller);
  return [
    { key: keys.minute, what: "requests", window: "minute", limit: MCP_RATE.minute.limit },
    { key: keys.tenMinutes, what: "requests", window: "tenMinutes", limit: tenMinutes },
  ];
};

/** What an audit entry keeps of a reset: the counts the windows had (`requests.day`, `posts.minute`…). */
export const quotaSnapshot = (meters: readonly QuotaMeter[]) => {
  const out: Record<string, Record<string, number>> = {};
  for (const m of meters) {
    out[m.what] ??= {};
    const bucket = out[m.what] as Record<string, number>;
    bucket[m.window] = (bucket[m.window] ?? 0) + m.used;
  }
  return out;
};
