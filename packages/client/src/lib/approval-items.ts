import type { Approval } from "../api/types";

/** In the order the agent asked: by when, then by id (time-ordered), so two asked in the same instant keep theirs. */
export const byAsked = (a: Pick<Approval, "createdAt" | "id">, b: Pick<Approval, "createdAt" | "id">) =>
  a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/**
 * The requests on one approval card, oldest first: the card's own (`first`) and every request of the agent
 * that joined it in that conversation (same `messageId`, server side `openApprovalCard`).
 */
export function approvalCardItems(list: readonly Approval[] | undefined, messageId: string, first?: Approval) {
  const byId = new Map<string, Approval>();
  // The first copy of an id wins: callers put the freshest list first.
  for (const a of [...(list ?? []), ...(first ? [first] : [])])
    if ((a.messageId === messageId || a === first) && !byId.has(a.id)) byId.set(a.id, a);
  return [...byId.values()].sort(byAsked);
}
