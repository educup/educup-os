import { describe, expect, test } from "bun:test";
import { outgoingTimePlacement } from "../../src/features/chat/logic";

describe("a message I send reads as sent at once", () => {
  test("its time is there from the start, under my rows or behind the pull in bubbles, so nothing moves when the server's copy lands", () => {
    for (const run of ["solo", "start", "mid", "end"] as const) {
      for (const local of ["pending", undefined] as const) {
        expect(outgoingTimePlacement(local, run, true)).toBe("swipe");
        expect(outgoingTimePlacement(local, run, false)).toBe(run === "solo" || run === "end" ? "footer" : null);
      }
      expect(outgoingTimePlacement("failed", run, true)).toBeNull();
      expect(outgoingTimePlacement("failed", run, false)).toBeNull();
    }
  });
});
