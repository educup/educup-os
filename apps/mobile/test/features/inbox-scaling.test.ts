import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { indexWaiting } from "../../src/features/activity/indexWaiting";

test("requests retain identity and count only approvals on the same card", () => {
  const requests = Array.from({ length: 1000 }, (_, i) => ({
    id: String(i),
    messageId: i % 5 === 0 ? null : String(i % 10),
  }));
  const { byId, counts } = indexWaiting(requests);
  expect(byId.size).toBe(1000);
  expect(byId.get("913")).toBe(requests[913]);
  expect(counts.size).toBe(8);
  expect(counts.get("3")).toBe(100);
  expect(counts.has("null")).toBe(false);
  expect(indexWaiting([]).counts.size).toBe(0);
});

test("notification rows share screen subscriptions and the native window retains item keys", () => {
  const read = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), "utf8");
  const screen = read("features/activity/ActivityScreen.tsx");
  for (const row of ["WaitingRow", "ActivityRow"]) {
    const body = screen.split(`memo(function ${row}(`)[1]?.split("\n});")[0];
    expect(body).toBeDefined();
    expect(body).not.toMatch(
      /use(?:Tracking|NotificationAction|WaitingApprovals|AiStatus|Warm|InboxReminder|SetChatPrefs)\(/,
    );
    expect(body).toContain("track(n)");
  }
  const rows = read("ui/TitleRows.tsx");
  expect(rows).toContain("<Animated.FlatList");
  expect(rows).toContain("keyExtractor={(row) => row.key}");
  expect(read("ui/LargeTitleScreen.tsx")).toContain("if (rows && !slot)");
});
