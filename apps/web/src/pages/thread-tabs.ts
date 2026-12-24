import type { ThreadTab } from "@agenteschat/client";

// Apart from the threads page so the route's search check doesn't load the page itself.

/** Missions have a page of their own (`/missions`): a link to their old tab here goes on to it. */
export const THREAD_TABS = [
  "following",
  "all",
  "working",
  "closed",
  "archived",
] as const satisfies readonly ThreadTab[];
export type ThreadsTab = (typeof THREAD_TABS)[number];
