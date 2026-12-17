import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { soundForEvent } from "@agenteschat/client/lib/sounds";
import { activityDoneAll } from "../../src/features/activity/logic";

const src = (f: string) => readFileSync(new URL(`../../src/${f}`, import.meta.url), "utf8");

test("what the person brings back (the undo of Clear all) rings nothing on the phone; news does", () => {
  const events = src("features/shared/userEvents.ts");
  expect(events).toContain("soundForEvent(event, ");
  expect(events).not.toContain("soundForNotification(");
  const notification = {
    id: "n1",
    kind: "mention",
    waiting: false,
    readAt: null,
    doneAt: null,
    snoozedUntil: null,
  } as Parameters<typeof soundForEvent>[0]["notification"];
  expect(soundForEvent({ type: "notification.upserted", notification, alert: false }, false)).toBeNull();
  expect(soundForEvent({ type: "notification.upserted", notification }, false)).toBe("mention");
});

test("Clear all uses the active filter and excludes requests that still need a decision", () => {
  const screen = src("features/activity/ActivityScreen.tsx");
  expect(screen).toContain("useClearAll(listFilter, counts, items, busy)");
  expect(screen).toContain("clearAll && !library && !scope && !historyView");
  const counts = { all: 5, mentions: 3, unread: 4, updates: 0, reactions: 1, waiting: 2 };
  expect(activityDoneAll("all", counts, [])).toEqual({ type: "doneAll", filter: "all" });
  expect(activityDoneAll("waiting", counts, [])).toBeNull();
  expect(activityDoneAll("done", counts, [])).toBeNull();
  expect(activityDoneAll("all", { ...counts, all: 2 }, [])).toBeNull();
});
