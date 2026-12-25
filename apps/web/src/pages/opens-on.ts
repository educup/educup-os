import type { ArtifactFilters, ArtifactKind, MissionListQuery, NotificationFilter } from "@agenteschat/client";
import { addDays, startOfWeek } from "@agenteschat/client/lib/calendar";
import type { DriveSort, DriveWho } from "@agenteschat/client/lib/drive";
import { dateOnly } from "@agenteschat/client/lib/format";
import { type InboxFilter, inboxListFilter, isHistoryFilter } from "@agenteschat/client/lib/notifications";
import type { WebCalendarView } from "@/components/calendar/CalendarHeader";
import type { CalendarSearch } from "@/lib/calendar-search";
import { STORAGE_KEYS, storage } from "@/lib/storage";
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

/** Under this the month is a small one and the week shows three days. */
export const CALENDAR_COMPACT = 760;

/** Where this person's last view of a workspace's calendar is kept. */
export const calendarViewKey = (orgId: string, userId: string) => `${STORAGE_KEYS.calendarView}.${userId}.${orgId}`;

const isCalendarView = (v: unknown): v is WebCalendarView => v === "agenda" || v === "week" || v === "month";

/**
 * The calendar's view and the day it stands on: the one its address names, else the one this person left, else the week
 * (held, DIVERGENCE.md: upstream's opens on the schedule). A linked event opens in the schedule, which always has room
 * for its card.
 */
export function calendarOpensOn(
  search: Pick<CalendarSearch, "open" | "day" | "view">,
  viewKey: string,
  today: Date,
): { view: WebCalendarView; focus: Date } {
  const saved = storage.get(viewKey);
  return {
    view: search.view ?? (search.open ? "agenda" : isCalendarView(saved) ? saved : "week"),
    focus: search.day ? dateOnly(search.day) : today,
  };
}

/** The days the calendar reads for a view: `to` is the first one after them. */
export function calendarDays(view: WebCalendarView, focus: Date, compact: boolean, weekStart: 0 | 1) {
  const month = new Date(focus.getFullYear(), focus.getMonth(), 1);
  const days = compact ? 3 : 7;
  const from = view !== "week" ? month : compact ? focus : startOfWeek(focus, weekStart);
  // The schedule reads on into the next month, so the end of one is not the end of what comes.
  const to =
    view === "week"
      ? addDays(from, days)
      : new Date(month.getFullYear(), month.getMonth() + (view === "agenda" ? 2 : 1), 1);
  return { month, days, from, to };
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
