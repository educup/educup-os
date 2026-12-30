import { expect, test } from "bun:test";
import { dateShortcuts } from "../src/lib/support-history";

test("history shortcuts use complete local months, years and days outside the rolling import", () => {
  const january = new Date(2026, 0, 2, 15, 45).getTime();
  expect(dateShortcuts(january, 1)).toEqual([
    { key: "anyDate", from: "", until: "" },
    { key: "previousMonth", from: "2025-12-01", until: "2025-12-31" },
    { key: "previousYear", from: "2025-01-01", until: "2025-12-31" },
    { key: "beforeImport", from: "", until: "2025-12-31" },
  ]);
  const march = new Date(2024, 2, 1, 0, 5).getTime();
  expect(dateShortcuts(march)[1]).toEqual({ key: "previousMonth", from: "2024-02-01", until: "2024-02-29" });
  expect(dateShortcuts(march, 0).some((p) => p.key === "beforeImport")).toBe(false);
});
