import { expect, test } from "bun:test";
import type { TFunction } from "i18next";
import { alertTime } from "../src/features/chat/alert-time";

test("alert row timestamps work on Hermes, even with a malformed older event", () => {
  const previous = Intl.RelativeTimeFormat;
  const now = new Date(2026, 3, 4, 12);
  const t = ((key: string) => key) as TFunction;
  try {
    Reflect.deleteProperty(Intl, "RelativeTimeFormat");
    expect(alertTime(t, "es", new Date(2026, 3, 3, 12).toISOString(), now)).toBe("ayer");
    expect(alertTime(t, "en", now.toISOString(), now)).toBe("common.now");
    expect(alertTime(t, "es", "invalid", now)).toBe("");
  } finally {
    Object.assign(Intl, { RelativeTimeFormat: previous });
  }
});
