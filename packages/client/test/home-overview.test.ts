import { expect, test } from "bun:test";
import { dayOverview } from "../src/lib/home";

test("overview uses local calendar days, incomplete tasks, inclusive all-day dates and the current viewer's RSVP", () => {
  const now = new Date(2026, 11, 17, 12).valueOf();
  const start = new Date(2026, 11, 17, 14).toISOString();
  const end = new Date(2026, 11, 17, 15).toISOString();
  const event = { start, end, rsvp: [], allDay: false };
  expect(
    dayOverview(
      now,
      "me",
      [
        { dueDate: "2026-12-17", status: "todo" },
        { dueDate: "2026-12-17", status: "done" },
        { dueDate: "2026-12-18", status: "in_progress" },
      ],
      [
        event,
        { ...event, end: new Date(now).toISOString() },
        { ...event, start: new Date(2026, 11, 18).toISOString() },
        { ...event, allDay: true, startDate: "2026-12-16", endDate: "2026-12-17" },
        { ...event, rsvp: [{ type: "person", id: "me", status: "declined" }] },
        { ...event, rsvp: [{ type: "person", id: "other", status: "declined" }] },
      ],
    ),
  ).toEqual({ tasks: 1, events: 3 });
  expect(dayOverview(now, "me", undefined, undefined)).toEqual({ tasks: undefined, events: undefined });
});
