export function canModerate(org: { role?: string; permissions?: readonly string[] } | null | undefined) {
  return org?.role === "owner" || org?.permissions?.includes("administrator") === true;
}

/** What a report is about: a message (its author when a person) or a person. */
export type ReportTarget = { messageId: string; personId: string | null } | { userId: string };

export function reportTarget(
  message: {
    id: string;
    local?: "pending" | "failed";
    deletedAt?: string | null;
    author: { type: string; id?: string | null };
  },
  meId: string | null,
) {
  if (!meId || message.local || message.deletedAt || (message.author.type === "person" && message.author.id === meId))
    return null;
  return { messageId: message.id, personId: message.author.type === "person" ? (message.author.id ?? null) : null };
}

export function reviewActions(
  report: { userId: string | null; messageId: string | null; canDelete: boolean; canSuspend: boolean },
  meId: string | null,
) {
  return {
    remove: report.canDelete && !!report.messageId,
    suspend: report.canSuspend && !!meId && !!report.userId && report.userId !== meId,
  };
}
