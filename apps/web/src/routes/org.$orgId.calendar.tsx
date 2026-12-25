import { createFileRoute, useSearch } from "@tanstack/react-router";
import { calendarSearch } from "@/lib/calendar-search";
import { prefetchCalendar } from "@/lib/prefetch-pages";
import { CalendarPage } from "@/pages/CalendarPage";

/** Calendário; `?open={eventId}&day={YYYY-MM-DD}` (an invitation's email) opens that event on its week. */
export const Route = createFileRoute("/org/$orgId/calendar")({
  validateSearch: calendarSearch,
  loader: (route) => prefetchCalendar(route, calendarSearch(route.location.search)),
  component: () => (
    <main className="shell__main shell__main--chat">
      <CalendarPage {...useSearch({ from: "/org/$orgId/calendar" })} />
    </main>
  ),
});
