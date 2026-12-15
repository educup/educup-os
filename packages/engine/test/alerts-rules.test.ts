import { describe, expect, test } from "bun:test";
import { matchAlertRules } from "../src/alerts";
import { AlertSettingsSchema } from "../src/alerts-schema";
import { NOTICE_CATEGORIES, noticeOn } from "../src/notice-prefs";
import { renderPush } from "../src/push-messages";

const rule = (id: string, extra: Record<string, unknown>) =>
  AlertSettingsSchema.parse({
    rules: [
      {
        id,
        name: id,
        conditions: { events: ["fired"] },
        action: { type: "agent", agentId: crypto.randomUUID() },
        ...extra,
      },
    ],
  }).rules[0];

describe("alert rules (ADR 0308)", () => {
  test("a rule is off until enabled and agent rules wait for the channel switch", () => {
    const settings = AlertSettingsSchema.parse({
      rules: [
        { id: "a", name: "a", conditions: { events: ["fired"] }, action: { type: "notify", userIds: [], roleIds: [] } },
      ],
    });
    expect(settings.agentRules).toBe(false);
    expect(settings.rules[0]?.enabled).toBe(false);
    expect(matchAlertRules(settings, { severity: "critical", source: null }, "fired")).toEqual([]);
  });

  test("conditions match the event, a severity in the set and a source in the set, ignoring case, in order", () => {
    const a = rule("a", { enabled: true, conditions: { events: ["fired", "reopened"], severities: ["critical"] } });
    const b = rule("b", { enabled: true, conditions: { events: ["fired"], sources: ["CloudWatch"] } });
    const c = rule("c", { enabled: true, conditions: { events: ["repeated"] } });
    const settings = { autoResolveInfo: false, agentRules: true, rules: [a, b, c].flatMap((r) => (r ? [r] : [])) };
    const ids = (severity: "critical" | "info", source: string | null, event: "fired" | "reopened" | "repeated") =>
      matchAlertRules(settings, { severity, source }, event).map((r) => r.id);
    expect(ids("critical", "cloudwatch", "fired")).toEqual(["a", "b"]);
    expect(ids("info", "cloudwatch", "fired")).toEqual(["b"]);
    expect(ids("info", "stripe", "fired")).toEqual([]);
    expect(ids("critical", null, "reopened")).toEqual(["a"]);
    expect(ids("info", null, "repeated")).toEqual(["c"]);
  });

  test("the schema refuses duplicate ids, empty event sets and unknown severities", () => {
    const base = {
      id: "a",
      name: "a",
      conditions: { events: ["fired"] },
      action: { type: "agent", agentId: crypto.randomUUID() },
    };
    expect(AlertSettingsSchema.safeParse({ rules: [base, base] }).success).toBe(false);
    expect(AlertSettingsSchema.safeParse({ rules: [{ ...base, conditions: { events: [] } }] }).success).toBe(false);
    expect(
      AlertSettingsSchema.safeParse({ rules: [{ ...base, conditions: { events: ["fired"], severities: ["panic"] } }] })
        .success,
    ).toBe(false);
  });
});

describe("the Alerts notification category", () => {
  test("is on by default and its off switch wins, even for someone only on mentions and requests", () => {
    expect(NOTICE_CATEGORIES).toContain("alerts");
    expect(noticeOn({}, "alert", false)).toBe(true);
    expect(noticeOn({ alerts: false }, "alert", false)).toBe(false);
    expect(noticeOn({ mentionsAndRequestsOnly: true }, "alert", false)).toBe(true);
    expect(noticeOn({ mentionsAndRequestsOnly: true, alerts: false }, "alert", false)).toBe(false);
  });

  test("a push says what happened to the alert", () => {
    const text = (status: string, reason: string) =>
      renderPush("en", { kind: "alert", waiting: false, title: "RDS CPU high", text: "CPU 95%", status, reason });
    expect(text("fired", "critical")).toMatchObject({ title: "Critical: RDS CPU high", body: "CPU 95%" });
    expect(text("resolved", "critical").title).toBe("Resolved: RDS CPU high");
    expect(text("fired", "info").title).toBe("RDS CPU high");
  });
});
