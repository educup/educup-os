import type { Filters } from "@agenteschat/client/lib/support-types";
import type { IconName } from "@agenteschat/ui";
export const viewIcons = {
  mine: "person",
  mentions: "at",
  created: "edit",
  all: "inbox",
  unassigned: "audiencePeople",
  favorites: "star",
  tickets: "issues",
  ai: "sparkle",
  human: "hand",
  escalated: "arrowUp",
  waiting: "clock",
  unanswered: "reply",
  priority: "flag",
} as const satisfies Record<Filters["view"], IconName>;
