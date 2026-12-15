import { z } from "zod";

/** An alert's weight (ADR 0308): critical red, warning amber, info neutral. */
export const ALERT_SEVERITIES = ["critical", "warning", "info"] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];
/** What happened to an alert, as rules match it. */
export const ALERT_EVENTS = ["fired", "reopened", "resolved", "repeated"] as const;
export type AlertEvent = (typeof ALERT_EVENTS)[number];
/** Lines kept on an alert's history, the newest last. */
export const ALERT_HISTORY_MAX = 50;
/** A `repeated` rule notifies about one alert at most once in this window. */
export const ALERT_REPEAT_THROTTLE_MS = 30 * 60_000;

const httpsUrl = z
  .url({ protocol: /^https$/ })
  .max(2048)
  .refine((value) => {
    const u = new URL(value);
    return !u.username && !u.password;
  });

/** `PUT /api/v1/channels/{channelId}/alerts/{key}` and the `upsert_alert` tool. */
export const AlertUpsertSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  content: z.string().trim().min(1).max(8000),
  severity: z.enum(ALERT_SEVERITIES).default("info"),
  status: z.enum(["firing", "resolved"]).optional(),
  source: z.string().trim().min(1).max(60).optional(),
  external_url: httpsUrl.optional(),
  occurred_at: z.iso.datetime({ offset: true }).optional(),
});
export type AlertUpsert = z.input<typeof AlertUpsertSchema>;
export const ALERT_KEY_MAX = 256;

const id = z.string().trim().min(1).max(80);
const source = z.string().trim().min(1).max(60);
const notify = z.strictObject({
  type: z.literal("notify"),
  userIds: z.array(z.string().min(1).max(256)).max(50),
  roleIds: z.array(z.uuid()).max(20),
});
const agent = z.strictObject({ type: z.literal("agent"), agentId: z.uuid() });
export const AlertRuleSchema = z.strictObject({
  id,
  name: z.string().trim().min(1).max(80),
  enabled: z.boolean().default(false),
  conditions: z.strictObject({
    events: z.array(z.enum(ALERT_EVENTS)).min(1).max(4),
    severities: z.array(z.enum(ALERT_SEVERITIES)).max(3).optional(),
    sources: z.array(source).max(20).optional(),
  }),
  action: z.discriminatedUnion("type", [notify, agent]),
});
export type AlertRule = z.infer<typeof AlertRuleSchema>;
const unique = (items: { id: string }[]) => new Set(items.map((i) => i.id)).size === items.length;
export const AlertSettingsSchema = z.strictObject({
  /** "Let rules assign agents": off, an agent rule does nothing. */
  autoResolveInfo: z.boolean().default(false),
  agentRules: z.boolean().default(false),
  rules: z.array(AlertRuleSchema).max(32).refine(unique).default([]),
});
export type AlertSettings = z.infer<typeof AlertSettingsSchema>;

/** One line of an alert's history: what happened and when (ISO). */
export interface AlertHistoryLine {
  at: string;
  event: AlertEvent;
  count: number;
}

/** What `meta.alert` holds on an alert's root; triage stays in `meta.forum`. */
export interface AlertMeta {
  key: string;
  severity: AlertSeverity;
  source: string | null;
  /** `event`: a one-off (a sale, a sign-up), no lifecycle. */
  state: "firing" | "resolved" | "event";
  count: number;
  firstAt: string;
  lastAt: string;
  occurredAt: string | null;
  externalUrl: string | null;
  history: AlertHistoryLine[];
  /** The last applied request: a retry with the same digest and `occurred_at` changes nothing. */
  digest: string;
  /** The agent a rule assigned (one per alert). */
  agentId?: string;
  /** When a `repeated` rule last notified about this alert (ISO). */
  repeatNotifiedAt?: string;
}
