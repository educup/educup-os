import { z } from "@hono/zod-openapi";

/** One rate limit as an admin reads it (ADR 0281 addendum of 2026-12-14, ADR 0251 addendum of the same day). */
export const QuotaMeter = z
  .object({
    what: z.enum(["requests", "posts"]).openapi({ description: "`requests`: calls; `posts`: messages written." }),
    window: z.enum(["minute", "tenMinutes", "day"]),
    used: z.number().int().openapi({ description: "Used in the open window, at most `limit`." }),
    limit: z.number().int(),
    limited: z.boolean().openapi({ description: "Spent: calls are refused until `resetsAt`." }),
    resetsAt: z.string().nullable().openapi({ description: "When the open window ends; null: none is open." }),
  })
  .openapi("QuotaMeter");
