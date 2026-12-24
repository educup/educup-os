import type { ArtifactFilters, ArtifactKind, MissionListQuery, NotificationFilter } from "@agenteschat/client";
import { addDays, type CalendarView, startOfDay, viewRange } from "@agenteschat/client/lib/calendar";
import type { DriveSort, DriveWho } from "@agenteschat/client/lib/drive";
import { dateOnly } from "@agenteschat/client/lib/format";
import { type InboxFilter, inboxListFilter, isHistoryFilter } from "@agenteschat/client/lib/notifications";
import { PHONE_QUERY } from "@/components/NavDrawer";
import { matchesNow } from "@/hooks/useMatchMedia";
import { calendarBounds } from "@/lib/calendar-range";
import type { ThreadsTab } from "./thread-tabs";

/*
 * What a page asks the server for as it opens, from its address: read by the page itself and by what asks ahead of it
 * (`lib/prefetch-pages.ts`), so both name the same lists. Apart from the pages, so a route doesn't load one to know.
 */

/** Threads: the tab in the address, or every thread of the channel it names, or the ones I follow. */
export const threadsOpenOn = (search: { tab?: ThreadsTab; channel?: string }) => ({
  tab: search.tab ?? (search.channel ? "all" : "following"),
  ...(search.channel ? { channelId: search.channel } : {}),
});

/** The Drive's list for what its toolbar holds: every filter and the order go to the server. */
export function driveFilters({
  folder,
  search = "",
  kinds = [],
  channelIds = [],
  authors = [],
  who = "all",
  sort = "recent",
}: {
  folder: string | null;
  search?: string;
  kinds?: ArtifactKind[];
  channelIds?: string[];
  authors?: string[];
  who?: DriveWho;
  sort?: DriveSort;
}): ArtifactFilters {
  const f: ArtifactFilters = {};
  const filtered = search || kinds.length > 0 || channelIds.length > 0 || authors.length > 0 || who !== "all";
  // Browsing shows one folder; a search or a filter looks through the whole Drive, as Google Drive's does.
  if (!filtered) f.folderId = folder;
  if (search) f.q = search;
  if (kinds.length > 0) f.kinds = kinds;
  if (channelIds.length > 0) f.channelIds = channelIds;
  const picked = authors.flatMap((key) => {
    const [type, id] = key.split(":");
    return (type === "agent" || type === "person") && id ? [{ type, id } as const] : [];
  });
  if (picked.length > 0) f.authors = picked;
  if (who !== "all") f.who = who;
  if (sort !== "recent") f.sort = sort;
  return f;
}

/** The calendar's view and the day it stands on. A phone's width holds one day's column, not seven unreadable ones. */
export const calendarOpensOn = (day: string | undefined, today: Date): { view: CalendarView; focus: Date } => ({
  view: matchesNow(PHONE_QUERY) ? "day" : "week",
  focus: startOfDay(day ? dateOnly(day) : today),
});

/** The calendar's two reads, `today` as its zone has it: the days on screen, and the two weeks "Upcoming" looks through. */
export function calendarReads(view: CalendarView, focus: Date, today: Date, zone: string) {
  const { from, to } = viewRange(view, focus);
  return {
    range: calendarBounds(from, to, zone),
    soon: calendarBounds(today, addDays(today, 14), zone),
  };
}

/** The inbox's filter when its address names none. */
export const inboxOpensOn = (search: { filter?: InboxFilter; approval?: string; agent?: string }): InboxFilter =>
  search.filter ?? (search.approval || search.agent ? "all" : "forYou");

/** The inbox's list for a filter: the ones about what was decided read the whole list, in no scope. */
export const inboxReads = (filter: InboxFilter, scope: string): readonly [NotificationFilter, string] => [
  inboxListFilter(filter),
  isHistoryFilter(filter) ? "" : scope,
];

/** Home's missions: the ones that wait on me, and the ones agents are on. */
export const MISSIONS_WAITING_YOU: MissionListQuery = { status: "waiting_you", limit: 50 };
export const MISSIONS_ACTIVE: MissionListQuery = { status: "active" };
