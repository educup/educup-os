/** A value missing from an event is unknown. An explicit null or empty string is a recorded empty value. */
export type ActivityValue = string | number | boolean | null;
type Change = { before?: ActivityValue; after?: ActivityValue };
export type ActivityChange =
  | (Change & { kind: "field"; field: string })
  | (Change & { kind: "priority" | "ticketStatus" | "status" })
  | { kind: "tags"; added: string[]; removed: string[] }
  | { kind: "assignee"; target: "admin" | "team" | "bot" | "unassigned"; name?: string }
  | { kind: "snooze"; until: number };

/** A ticket and its originating conversation may share a timeline. Only the matching
 * event can supply a missing status or tag delta, never the case's present values. */
export type RelatedChange = {
  id: string;
  type: string;
  at: number;
  change: ActivityChange;
};
