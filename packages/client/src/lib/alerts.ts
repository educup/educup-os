import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useState } from "react";
import type { AlertEvent, AlertMeta, AlertRule, AlertSettings, AlertSeverity } from "../api/alerts";
import { useApi } from "../api/context";
import type { ForumPost } from "../api/forum";
import { useRoles } from "../api/queries";
import type { Channel, Message } from "../api/types";
import { type Forum, postOf, useForum } from "./forum";
import type { Control } from "./forum-controls";
import { byMoment } from "./order";

export type * from "../api/alerts";
export const ALERT_TABS = ["open", "resolved", "all"] as const;
export type AlertTab = (typeof ALERT_TABS)[number];
export const ALERT_SEVERITIES = ["critical", "warning", "info"] as const satisfies readonly AlertSeverity[];
export const ALERT_EVENTS = ["fired", "reopened", "resolved", "repeated"] as const satisfies readonly AlertEvent[];

/** An alerts channel (ADR 0308): listed apart in the sidebar, quiet, its unread a dot. */
export const isAlertsChannel = (c: Pick<Channel, "layout">) => c.layout === "alerts";

/** The board's row of a root: its triage (`meta.forum`) and its alert (`meta.alert`); null for anything else. */
export function alertOf(m: Message): { m: Message; p: ForumPost; a: AlertMeta } | null {
  const p = postOf(m);
  const a = m.meta?.alert as AlertMeta | undefined;
  if (!p || !a || typeof a.key !== "string" || !ALERT_SEVERITIES.includes(a.severity)) return null;
  return { m, p, a: { ...a, history: Array.isArray(a.history) ? a.history : [] } };
}
export type AlertRow = NonNullable<ReturnType<typeof alertOf>> & { unread: boolean };

/** What its status badge says: a one-off event, or the triage's open, in progress, resolved. */
export const alertStatus = (row: Pick<AlertRow, "p" | "a">) =>
  row.p.status === "resolved" ? "resolved" : row.a.state === "event" ? "event" : row.p.status;
/** The kit's tone of a severity: red, amber, neutral. */
export const severityTone = (s: AlertSeverity) => (s === "critical" ? "danger" : s === "warning" ? "warn" : "ink");

export type AlertFilters = { tab: AlertTab; source: string; severity: "" | AlertSeverity };
export const alertDefaults: AlertFilters = { tab: "open", source: "", severity: "" };

/** The rows of a tab and its filters, the pinned first, then by the newest activity. */
export function visibleAlerts(rows: AlertRow[], f: AlertFilters) {
  return rows
    .filter(
      (r) =>
        (f.tab === "all" || (f.tab === "resolved") === (r.p.status === "resolved")) &&
        (!f.source || r.a.source === f.source) &&
        (!f.severity || r.a.severity === f.severity),
    )
    .sort(
      (x, y) =>
        Number(y.p.pinned) - Number(x.p.pinned) ||
        byMoment(latest(y), latest(x)) ||
        byMoment(y.m.createdAt, x.m.createdAt),
    );
}
const latest = (r: AlertRow) => {
  const reply = r.m.replies?.lastAt ?? "";
  return reply > r.a.lastAt ? reply : r.a.lastAt;
};

/** "5 min ago", in the reader's language. */
export function relativeTime(iso: string, locale: string, now = Date.now()) {
  const seconds = Math.round((Date.parse(iso) - now) / 1000);
  const fmt = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [
    ["second", 60],
    ["minute", 60],
    ["hour", 24],
    ["day", 30],
    ["month", 12],
  ];
  let value = seconds;
  for (const [unit, size] of steps) {
    if (Math.abs(value) < size) return fmt.format(unit === "second" ? Math.min(0, value) : value, unit);
    value = Math.round(value / size);
  }
  return fmt.format(value, "year");
}

/** The board (ADR 0308): the forum's list and triage, the alert rows, the rules for managers. */
export function useAlerts(org: string, channel: string) {
  const f = useForum(org, channel);
  const api = useApi();
  const qc = useQueryClient();
  const key = ["org", org, "channel", channel, "alerts", "settings"];
  const endpoint = () => {
    if (!api.alerts) throw new Error("alerts.unavailable");
    return api.alerts(org, channel);
  };
  const settings = useQuery({ queryKey: key, queryFn: () => endpoint().settings() });
  const save = useMutation({
    mutationFn: (data: Partial<AlertSettings>) => endpoint().save(data),
    onSuccess: (data) => qc.setQueryData(key, data),
  });
  const [filters, setFilters] = useState(alertDefaults);
  const rows = f.posts.flatMap((post) => {
    const row = alertOf(post.m);
    return row ? [{ ...row, unread: post.unread }] : [];
  });
  const sources = [...new Set(rows.flatMap((r) => (r.a.source ? [r.a.source] : [])))].sort();
  const counts = Object.fromEntries(
    ALERT_TABS.map((tab) => [tab, visibleAlerts(rows, { ...alertDefaults, tab }).length]),
  ) as Record<AlertTab, number>;
  return { f, settings, save, filters, setFilters, rows: visibleAlerts(rows, filters), sources, counts };
}
export type Alerts = ReturnType<typeof useAlerts>;

const option = (value: string, label = value) => ({ value, label });
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2);
const toggled = <T>(list: readonly T[], item: T) =>
  list.includes(item) ? list.filter((x) => x !== item) : [...list, item];

export type AlertRuleItem = {
  id: string;
  name: string;
  error?: string;
  rows: Control[];
  conditions: Control[];
  action: Control[];
  moveUp?: () => void;
  remove: () => void;
};

/** "Alert rules": each rule's name, switch, conditions and action as controls the web and the phone draw alike. */
export function useAlertRulesDraft(t: TFunction, org: string, f: Forum, alerts: Alerts, close: () => void) {
  const roles = useRoles(org).data?.roles ?? [];
  const [draft, set] = useState<AlertSettings>(() => ({
    autoResolveInfo: alerts.settings.data?.autoResolveInfo ?? false,
    agentRules: alerts.settings.data?.agentRules ?? false,
    rules: alerts.settings.data?.rules ?? [],
  }));
  const people = f.roster.filter((x) => x.type === "person");
  const agents = f.roster.filter((x) => x.type === "agent");
  const toggle = (label: string, run: () => void, active: boolean, mode?: "toggle"): Control => ({
    kind: "action",
    label,
    run,
    active,
    ...(mode ? { mode } : {}),
  });
  const items: AlertRuleItem[] = draft.rules.map((rule, index) => {
    const change = (patch: Partial<AlertRule>) =>
      set({ ...draft, rules: draft.rules.map((x) => (x === rule ? { ...rule, ...patch } : x)) });
    const c = rule.conditions;
    const a = rule.action;
    const invalid =
      !rule.name.trim() ||
      rule.name.trim().length > 80 ||
      !c.events.length ||
      (a.type === "notify" ? !a.userIds.length && !a.roleIds.length : !a.agentId);
    const action: Control[] = [
      {
        kind: "select",
        label: t("alerts.action"),
        value: a.type,
        options: [option("notify", t("alerts.notify")), option("agent", t("alerts.agent"))],
        change: (type) =>
          change({
            action:
              type === "agent"
                ? { type: "agent", agentId: agents[0]?.id ?? "" }
                : { type: "notify", userIds: [], roleIds: [] },
          }),
      },
    ];
    if (a.type === "notify") {
      if (people.length) action.push({ kind: "heading", label: t("alerts.people") });
      for (const p of people)
        action.push(
          toggle(
            p.name,
            () => change({ action: { ...a, userIds: toggled(a.userIds, p.id) } }),
            a.userIds.includes(p.id),
          ),
        );
      if (roles.length) action.push({ kind: "heading", label: t("alerts.roles") });
      for (const r of roles)
        action.push(
          toggle(
            r.name,
            () => change({ action: { ...a, roleIds: toggled(a.roleIds, r.id) } }),
            a.roleIds.includes(r.id),
          ),
        );
    } else
      action.push({
        kind: "select",
        label: t("alerts.agentPick"),
        value: a.agentId,
        options: [option("", t("forum.none")), ...agents.map((x) => option(x.id, x.name))],
        change: (agentId) => change({ action: { type: "agent", agentId } }),
      });
    return {
      id: rule.id,
      name: rule.name,
      error: invalid ? t("alerts.invalidRule") : undefined,
      rows: [
        { kind: "text", label: t("alerts.name"), value: rule.name, change: (name) => change({ name }), long: false },
        toggle(t("alerts.enabled"), () => change({ enabled: !rule.enabled }), rule.enabled, "toggle"),
      ],
      conditions: [
        { kind: "heading", label: t("alerts.when") },
        ...ALERT_EVENTS.map((e) =>
          toggle(
            t(`alerts.event.${e}`),
            () => change({ conditions: { ...c, events: toggled(c.events, e) } }),
            c.events.includes(e),
          ),
        ),
        { kind: "heading", label: t("alerts.severity") },
        ...ALERT_SEVERITIES.map((s) =>
          toggle(
            t(`alerts.severities.${s}`),
            () => change({ conditions: { ...c, severities: toggled(c.severities ?? [], s) } }),
            c.severities?.includes(s) ?? false,
          ),
        ),
        {
          kind: "text",
          label: t("alerts.sources"),
          value: (c.sources ?? []).join(", "),
          long: false,
          change: (raw) =>
            change({
              conditions: {
                ...c,
                sources: [
                  ...new Set(
                    raw
                      .split(",")
                      .map((x) => x.trim().slice(0, 60))
                      .filter(Boolean),
                  ),
                ].slice(0, 20),
              },
            }),
        },
      ],
      action,
      moveUp:
        index > 0
          ? () => {
              const rules = [...draft.rules];
              rules.splice(index - 1, 0, ...rules.splice(index, 1));
              set({ ...draft, rules });
            }
          : undefined,
      remove: () => set({ ...draft, rules: draft.rules.filter((x) => x !== rule) }),
    };
  });
  const error = items.find((x) => x.error)?.error;
  return {
    items,
    autoResolveInfo: toggle(
      t("alerts.autoResolveInfo"),
      () => set({ ...draft, autoResolveInfo: !draft.autoResolveInfo }),
      draft.autoResolveInfo,
      "toggle",
    ),
    agentRules: toggle(
      t("alerts.agentRules"),
      () => set({ ...draft, agentRules: !draft.agentRules }),
      draft.agentRules,
      "toggle",
    ),
    addRule: () =>
      set({
        ...draft,
        rules: [
          ...draft.rules,
          {
            id: newId(),
            name: "",
            enabled: false,
            conditions: { events: ["fired", "reopened"] },
            action: { type: "notify", userIds: [], roleIds: [] },
          },
        ],
      }),
    full: draft.rules.length >= 32,
    error,
    valid: !error,
    submit: () =>
      alerts.save.mutate(
        {
          autoResolveInfo: draft.autoResolveInfo,
          agentRules: draft.agentRules,
          // Empty sets mean any: they aren't stored.
          rules: draft.rules.map((r) => ({
            ...r,
            name: r.name.trim(),
            conditions: {
              events: r.conditions.events,
              ...(r.conditions.severities?.length ? { severities: r.conditions.severities } : {}),
              ...(r.conditions.sources?.length ? { sources: r.conditions.sources } : {}),
            },
          })),
        },
        { onSuccess: close },
      ),
  };
}
