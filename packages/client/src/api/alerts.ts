import { enc, type Requester } from "./http";

/** An alert's weight (ADR 0308): critical red, warning amber, info neutral. */
export type AlertSeverity = "critical" | "warning" | "info";
export type AlertEvent = "fired" | "reopened" | "resolved" | "repeated";
export type AlertRule = {
  id: string;
  name: string;
  enabled: boolean;
  conditions: { events: AlertEvent[]; severities?: AlertSeverity[]; sources?: string[] };
  action: { type: "notify"; userIds: string[]; roleIds: string[] } | { type: "agent"; agentId: string };
};
export type AlertSettings = { autoResolveInfo: boolean; agentRules: boolean; rules: AlertRule[] };
export type AlertSettingsView = AlertSettings & { canManage: boolean };
/** What `meta.alert` holds on an alert's root; its triage is `meta.forum`. */
export type AlertMeta = {
  key: string;
  severity: AlertSeverity;
  source: string | null;
  state: "firing" | "resolved" | "event";
  count: number;
  firstAt: string;
  lastAt: string;
  occurredAt: string | null;
  externalUrl: string | null;
  history: { at: string; event: AlertEvent; count: number }[];
  agentId?: string;
};

export function createAlertsApi(request: Requester) {
  return (org: string, channel: string) => {
    const base = `/api/app/organizations/${enc(org)}/channels/${enc(channel)}/alerts/settings`;
    return {
      settings: () => request<AlertSettingsView>(base),
      save: (json: Partial<AlertSettings>) => request<AlertSettingsView>(base, { method: "PUT", json }),
    };
  };
}
