import type { ApiClient } from "@agenteschat/client";
import type { AlertMeta, AlertSettingsView } from "@agenteschat/client/lib/alerts";
import { ENG_ID, type FakeState } from "./fake-api";

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const post = (title: string, status: "open" | "resolved") => ({
  title,
  tags: [],
  status,
  priority: "normal",
  pinned: false,
  fields: {},
  assigneeId: null,
  solutionId: null,
  templateId: null,
});
const alert = (over: Partial<AlertMeta>): AlertMeta => ({
  key: "db-cpu",
  severity: "critical",
  source: "cloudwatch",
  state: "firing",
  count: 12,
  firstAt: at(60),
  lastAt: at(2),
  occurredAt: null,
  externalUrl: "https://console.example.com/alarm/db-cpu",
  history: [{ at: at(60), event: "fired", count: 1 }],
  ...over,
});

/** #engineering as an alerts channel (ADR 0308): an open critical alert and a resolved payment warning. */
export function alertsFixture(api: ApiClient, state: FakeState) {
  const channel = state.channels.find((x) => x.id === ENG_ID);
  const root = state.messages.find((x) => x.id === "m-1");
  if (!channel || !root) throw new Error("Missing alerts fixture");
  channel.layout = "alerts";
  const open = { ...root, body: "CPU above 90%", meta: { forum: post("RDS CPU high", "open"), alert: alert({}) } };
  const done = {
    ...root,
    id: "m-alert-2",
    body: "Payment failed for order 77",
    meta: {
      forum: post("Payment failed", "resolved"),
      alert: alert({ key: "pay-77", severity: "warning", source: "stripe", state: "resolved", count: 1 }),
    },
  };
  const settings: AlertSettingsView = { autoResolveInfo: false, agentRules: false, rules: [], canManage: true };
  const saved: unknown[] = [];
  const forum = { layout: "alerts" as const, tags: [], templates: [], rules: [], canManage: true };
  api.forum = () => ({
    settings: async () => forum,
    save: async () => forum,
    list: async () => ({ messages: [open, done] }),
    create: async () => open,
    patch: async () => open,
  });
  api.alerts = () => ({
    settings: async () => settings,
    save: async (patch) => {
      saved.push(patch);
      return Object.assign(settings, patch);
    },
  });
  return { saved };
}
