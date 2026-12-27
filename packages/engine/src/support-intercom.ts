import { z } from "zod";
import type { SupportPage } from "./support-inbox";

// https://developers.intercom.com/docs/references/rest-api/api.intercom.io/conversations/listconversations
const conversation = z.object({
  id: z.string().min(1),
  title: z.string().nullish(),
  state: z.string().min(1),
  team_assignee_id: z.union([z.number().int().positive(), z.string().min(1)]).nullable(),
  admin_assignee_id: z.union([z.number().int().positive(), z.string().regex(/^\d+$/)]).nullish(),
  waiting_since: z.number().int().nonnegative().nullish(),
  updated_at: z.number().int().nonnegative(),
});
type Get = (path: string, headers: Record<string, string>) => Promise<unknown>;
const headers = () => ({ "Intercom-Version": "2.18", Accept: "application/json" });
function summary(row: z.infer<typeof conversation>) {
  return {
    externalId: row.id,
    assigneeId: row.admin_assignee_id == null ? null : String(row.admin_assignee_id),
    waitingSince: row.waiting_since == null ? null : new Date(row.waiting_since * 1000),
    queueId: row.team_assignee_id === null ? "unassigned" : `team:${row.team_assignee_id}`,
    state: row.state,
    title: row.title ?? "",
    updatedAt: new Date(row.updated_at * 1000),
  };
}
const page = z.object({
  conversations: z.array(conversation).max(150),
  pages: z.object({ next: z.object({ starting_after: z.string().min(1) }).nullish() }),
});

// The host supplies an authenticated, region-specific reader for the selected account only.
export function intercomReader(get: Get) {
  return async (cursor: string | null): Promise<SupportPage> => {
    const params = new URLSearchParams({ per_page: "100" });
    if (cursor !== null) params.set("starting_after", cursor);
    const result = page.safeParse(await get(`/conversations?${params}`, headers()));
    if (!result.success) throw new Error("Invalid Intercom conversation page");
    return {
      items: result.data.conversations.map(summary),
      next: result.data.pages.next?.starting_after ?? null,
    };
  };
}

const detail = conversation.extend({
  conversation_parts: z.object({
    conversation_parts: z
      .array(
        z.object({
          id: z.string().min(1),
          part_type: z.string().min(1),
          created_at: z.number().int().nonnegative(),
          body: z.string().nullish(),
          redacted: z.boolean().optional(),
        }),
      )
      .max(100),
    pages: z.object({
      next: z
        .union([
          z.number().int().positive(),
          z.string().min(1),
          z.object({ page: z.number().int().positive().optional() }),
        ])
        .nullish(),
    }),
  }),
});

// Request a page explicitly so long conversations start at the oldest part. Never follow a provider URL.
export function intercomConversation(get: Get) {
  return async (id: string, pageNumber = 1) => {
    if (!/^\d+$/.test(id) || !Number.isSafeInteger(pageNumber) || pageNumber < 1)
      throw new Error("Invalid Intercom conversation request");
    const result = detail.safeParse(
      await get(`/conversations/${id}?display_as=plaintext&page=${pageNumber}&per_page=100`, headers()),
    );
    if (!result.success || result.data.id !== id) throw new Error("Invalid Intercom conversation");
    const { conversation_parts: parts, pages } = result.data.conversation_parts;
    return {
      summary: summary(result.data),
      parts: parts.map((p) => ({
        id: p.id,
        type: p.part_type,
        createdAt: new Date(p.created_at * 1000),
        body: p.redacted ? null : (p.body ?? null),
      })),
      next: pages.next == null ? null : pageNumber + 1,
    };
  };
}
