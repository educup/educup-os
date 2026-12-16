import { z } from "zod";
import type { SupportPage } from "./support-inbox";

// https://developers.intercom.com/docs/references/rest-api/api.intercom.io/conversations/listconversations
const page = z.object({
  conversations: z
    .array(
      z.object({
        id: z.string().min(1),
        title: z.string().nullish(),
        state: z.string().min(1),
        team_assignee_id: z.union([z.number().int().positive(), z.string().min(1)]).nullable(),
        updated_at: z.number().int().nonnegative(),
      }),
    )
    .max(150),
  pages: z.object({ next: z.object({ starting_after: z.string().min(1) }).nullish() }),
});

// The host supplies an authenticated, region-specific reader for the selected account only.
export function intercomReader(get: (path: string, headers: Record<string, string>) => Promise<unknown>) {
  return async (cursor: string | null): Promise<SupportPage> => {
    const params = new URLSearchParams({ per_page: "100" });
    if (cursor !== null) params.set("starting_after", cursor);
    const result = page.safeParse(
      await get(`/conversations?${params}`, { "Intercom-Version": "2.18", Accept: "application/json" }),
    );
    if (!result.success) throw new Error("Invalid Intercom conversation page");
    return {
      items: result.data.conversations.map((row) => ({
        externalId: row.id,
        queueId: row.team_assignee_id === null ? "unassigned" : `team:${row.team_assignee_id}`,
        state: row.state,
        title: row.title ?? "",
        updatedAt: new Date(row.updated_at * 1000),
      })),
      next: result.data.pages.next?.starting_after ?? null,
    };
  };
}
