import { expect, test } from "bun:test";
import { reminderDate, upcoming } from "../src/lib/inbox-options";

test("reminders follow the local calendar, skip elapsed slots and select the following weekday", () => {
  const now = new Date(2026, 11, 28, 18, 0);
  expect(
    upcoming(["1:09:00", "today:18:00", "today:17:00", "tomorrow:07:30", "in:45", "in:45"], now).map((x) => x.date),
  ).toEqual([new Date(2026, 11, 28, 18, 45), new Date(2026, 11, 29, 7, 30), new Date(2027, 0, 4, 9)]);
  expect(reminderDate("in:90", now).getTime() - now.getTime()).toBe(5400000);
  expect(upcoming([], now)).toEqual([]);
});
