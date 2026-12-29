import { expect, test } from "bun:test";
import { subject } from "../src/support-desk/normalize";
import {
  availability,
  deadlines,
  type Schedule,
  type Service,
  serviceConfig,
  status,
  updateClock,
  working,
  workingDue,
  workingTime,
} from "../src/support-desk/service-clock";

const hours: Schedule = { zone: "America/New_York", days: [1, 2, 3, 4, 5], start: 9 * 60, end: 17 * 60 };
const service: Service = { automatic: true, capacity: 10, first: 15, next: 30, resolution: 1440, hours };
const when = (text: string) => Date.parse(text);
const minute = 60000;
const friday = when("2026-03-06T16:55:00-05:00");
const monday = when("2026-03-09T09:10:00-04:00");

test("office minutes skip closed days and daylight-saving transitions in the configured zone", () => {
  expect(working(friday, hours)).toBe(true);
  expect(working(friday + 5 * minute, hours)).toBe(false);
  expect(workingDue(friday, 15 * minute, hours)).toBe(monday);
  expect(workingTime(friday, monday, hours)).toBe(15 * minute);
  expect(workingTime(friday, monday)).toBe(monday - friday);
  const sunday = { ...hours, start: 60, end: 240, days: [0] };
  const spring = when("2026-03-08T01:00:00-05:00");
  expect(workingDue(spring, 120 * minute, sunday)).toBe(when("2026-03-08T04:00:00-04:00"));
  const fall = when("2026-11-01T01:00:00-04:00");
  expect(workingTime(fall, when("2026-11-01T04:00:00-05:00"), sunday)).toBe(240 * minute);
  expect(workingDue(fall, 240 * minute, sunday)).toBe(when("2026-11-01T04:00:00-05:00"));
  expect(workingTime(friday, workingDue(friday, 24 * 60 * minute, hours), hours)).toBe(24 * 60 * minute);
});
test("membership presence is required, absences take precedence and explicit availability can cover an extra shift", () => {
  const resting = { mode: "auto" as const, shift: { ...hours, days: [1, 2] } };
  expect(status(resting, friday, true, service)).toBe("offHours");
  expect(status(resting, monday, true, service)).toBe("available");
  expect(status({ mode: "available" }, friday, false, service)).toBe("offline");
  expect(status({ mode: "available", absent: { from: friday - 1, until: monday } }, friday, true, service)).toBe(
    "absent",
  );
  expect(status({ mode: "available" }, friday + 10 * minute, true, service)).toBe("available");
  expect(status({ mode: "away" }, monday, true, service)).toBe("away");
  expect(availability.safeParse({ ...resting, absent: { from: monday, until: friday } }).success).toBe(false);
  expect(serviceConfig.safeParse({ ...service, hours: { ...hours, zone: "No/Time" } }).success).toBe(false);
  expect(serviceConfig.safeParse({ ...service, capacity: 0 }).success).toBe(false);
});
function item(at: number, customer: number, admin?: number, state = "open") {
  return subject("conversation", {
    id: "1",
    source: { author: { type: "user" } },
    team_assignee_id: null,
    state,
    created_at: friday / 1000,
    updated_at: at / 1000,
    waiting_since: !admin || customer > admin ? customer / 1000 : null,
    statistics: { last_contact_reply_at: customer / 1000, last_admin_reply_at: admin ? admin / 1000 : null },
  });
}
test("the first response cannot be extended by another message and customer waits pause resolution", () => {
  const started = updateClock(null, item(friday, friday), service, friday);
  expect(deadlines(started, service).slaDueAt?.getTime()).toBe(monday);
  const again = updateClock(started, item(friday + minute, friday + minute), service, friday + minute);
  expect(deadlines(again, service).slaDueAt?.getTime()).toBe(monday);
  const replied = updateClock(again, item(monday, friday + minute, monday), service, monday);
  expect(replied).toMatchObject({ phase: "paused", firstMs: 15 * minute, accrued: 15 * minute, replies: 1, onTime: 1 });
  expect(deadlines(replied, service)).toEqual({ slaDueAt: null, resolutionDueAt: null });
  const follow = updateClock(
    replied,
    item(monday + 90 * minute, monday + 90 * minute, monday),
    service,
    monday + 90 * minute,
  );
  expect(follow?.phase).toBe("next");
  expect(deadlines(follow, service).slaDueAt?.getTime()).toBe(monday + 120 * minute);
  const closed = updateClock(
    follow,
    item(monday + 130 * minute, monday + 90 * minute, monday + 130 * minute, "closed"),
    service,
    monday + 130 * minute,
  );
  expect(closed).toMatchObject({ phase: "resolved", accrued: 55 * minute, replies: 2, onTime: 1 });
  expect(updateClock(null, item(friday, friday), { ...service, since: monday }, monday)).toBeNull();
  expect(updateClock(null, item(friday, friday), { ...service, since: monday }, monday, true)?.opened).toBe(monday);
});
