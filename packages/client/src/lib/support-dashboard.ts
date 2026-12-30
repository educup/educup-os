import { hasRight } from "@agenteschat/ui/support-access";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { dateFormat, numberFormat } from "./format";
import { recentView } from "./support-cache";
import type { Queue } from "./support-desk";
import { useRoster } from "./support-service";
import type { Operator, ServiceReport, TeamMetrics, Workload } from "./support-types";
import type { TextFor, Word } from "./support-words";

export const periods = ["7", "30", "90"];
export const columns = [
  ["name", "operator"],
  ["load", "activeWork"],
  ["replies", "serviceReplies"],
  ["notes", "notes"],
  ["closed", "serviceClosed"],
  ["outbound", "deskNew"],
] as const;
export type ReportPerson = Operator & Omit<ServiceReport["rows"][number], "id">;
export type Column = (typeof columns)[number][0];
export type ReportSort = { by: Column; asc: boolean };
export function sortPeople(rows: ReportPerson[], { by, asc }: ReportSort, locale: string) {
  const byName = new Intl.Collator(locale, { sensitivity: "base", numeric: true }).compare;
  return rows.slice().sort((a, b) => {
    const x = a[by],
      y = b[by];
    if (x == null || y == null) return x == null && y == null ? byName(a.name, b.name) : x == null ? 1 : -1;
    const order = typeof x === "number" && typeof y === "number" ? x - y : byName(String(x), String(y));
    return order * (asc ? 1 : -1) || byName(a.name, b.name);
  });
}
export type Stat = { label: Word; value: string; note?: string; tone?: "warn" | "info" | "ok" };
type Totals = NonNullable<ServiceReport["totals"]>;

export function duration(ms: number | null, locale: string) {
  if (ms == null) return "—";
  const n = numberFormat(locale, { maximumFractionDigits: 1 });
  if (ms > 0 && ms < 60000) return n.format(ms / 1000) + " s";
  if (ms < 3600000) return n.format(ms / 60000) + " min";
  const minutes = Math.round(ms / 60000);
  return n.format(Math.floor(minutes / 60)) + " h" + (minutes % 60 ? " " + (minutes % 60) + " min" : "");
}

export function periodStats(t: Totals, locale: string, l: TextFor) {
  const num = numberFormat(locale);
  const rating = numberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const metrics: Stat[] = [
    {
      label: "serviceCases",
      value: num.format(t.cases),
      note: t.overdue ? l("deskOverdue") + " · " + num.format(t.overdue) : undefined,
    },
    { label: "firstMedian", value: duration(t.first, locale) },
    { label: "resolutionMedian", value: duration(t.resolution, locale) },
    {
      label: "rating",
      value: t.rating == null ? "—" : rating.format(t.rating) + " / 5",
      note: t.stars ? num.format(t.stars) + " " + l(t.stars === 1 ? "deskScore" : "deskScores") : l("deskNone"),
    },
  ];
  const goals = (
    [
      ["replyTargetMet", t.timely, t.replies],
      ["resolutionTargetMet", t.onTarget, t.resolved],
      ["ratedPositive", t.positive, t.stars],
    ] as const
  ).map(([label, count, total]) => ({
    label,
    count,
    total,
    percent: total ? numberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(count / total) : "—",
    samples: total ? num.format(count) + " / " + num.format(total) : l("deskNone"),
  }));
  return { metrics, goals };
}

export function liveStats(rows: Workload["rows"], internal: boolean, locale: string): Stat[] {
  const n = numberFormat(locale);
  let open = 0,
    waiting = 0,
    overdue = 0,
    free = 0,
    known = true;
  for (const r of rows) {
    open += r.active;
    waiting += r.waiting;
    overdue += r.overdue;
    if (internal && r.unowned === undefined) known = false;
    free += internal ? (r.unowned ?? 0) : r.admin == null ? r.active : 0;
  }
  return [
    { label: "openMany", value: n.format(open) },
    { label: "deskWaiting", value: n.format(waiting), tone: waiting ? "info" : undefined },
    { label: internal ? "deskUnowned" : "deskProviderUnassigned", value: known ? n.format(free) : "—" },
    { label: "deskOverdue", value: n.format(overdue), tone: overdue ? "warn" : "ok" },
  ];
}

export function usePeriodBreakdown(report: ServiceReport | undefined, locale: string, l: TextFor) {
  const [key, setKey] = useState("deskTraffic");
  const modes = ["deskTraffic", "deskChannels", "deskDist"] as const;
  const menu = modes.map((k) => ({ key: k, label: l(k) }));
  const data = report?.insights;
  if (!data || !report?.totals?.cases) return;
  const { cases, stars } = report.totals;
  const day = dateFormat(locale, { month: "short", day: "numeric" });
  const at = dateFormat(locale, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const n = numberFormat(locale);
  const p = numberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const channels = [
    { name: l("email"), count: data.email },
    { name: l("messenger"), count: data.chat },
    { name: l("deskOther"), count: Math.max(0, cases - data.chat - data.email) },
  ];
  const series =
    key === "deskDist"
      ? data.scores.map((count, i) => ({ name: 5 - i + " / 5", count }))
      : key === "deskChannels"
        ? channels.sort((a, b) => b.count - a.count)
        : data.activity.map(({ start, end, count }) => {
            const span = Date.parse(end) - Date.parse(start);
            const f = span <= 86400000 ? at : day;
            return { name: f.format(new Date(start)) + " – " + f.format(new Date(end)), count };
          });
  const total = key === "deskDist" ? stars : cases;
  const max = key === "deskTraffic" ? Math.max(1, ...series.map((v) => v.count)) : Math.max(1, total);
  return {
    key,
    menu,
    setKey,
    total,
    hint: l(key === "deskDist" ? "deskTrendRating" : key === "deskChannels" ? "deskTrendChannel" : "deskTrendHint"),
    rows: series.map(({ name, count }) => ({
      name,
      count,
      max,
      percent: total ? p.format(count / total) : "—",
      value: n.format(count),
    })),
  };
}
export function useTeamSnapshot(q: Queue) {
  const team = q.account.policy?.deskRole === "supervisor" && hasRight(q.account.policy, "teamReports");
  const options = team ? q.account.teams.filter((t) => q.account.policy?.queueIds.includes("team:" + t.id)) : [];
  const [open, toggle] = useState(false);
  const [chosen, choose] = useState("");
  const id = options.find((v) => v.id === chosen)?.id ?? options[0]?.id;
  const active = !!id && open && q.enabled && !q.denied && team;
  const query = useQuery({
    ...recentView,
    queryKey: [...q.identity, "team-metrics", id],
    queryFn: ({ signal }) => q.api.get<TeamMetrics>("team-metrics", { team: id }, signal),
    enabled: active,
    staleTime: 60000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const snapshot = active && !query.isError ? query.data : undefined;
  const names = new Map(q.account.admins.map((p) => [p.id, p.name]));
  const rows = snapshot?.available
    ? snapshot.rows
        .map((r) => ({ ...r, name: names.get(r.admin) || r.admin }))
        .sort((a, b) => b.open - a.open || b.idle - a.idle)
    : [];
  return { open, toggle, id, options, choose, rows, query, snapshot };
}

export function useDashboard(q: Queue, locale: string, l: TextFor) {
  const [days, setDays] = useState("30");
  const service = !!q.account.service;
  const team = hasRight(q.account.policy, "teamReports");
  const enabled = q.enabled && !q.denied;
  const live = useQuery({
    ...recentView,
    queryKey: [...q.identity, "workload"],
    enabled: enabled && team,
    queryFn: ({ signal }) => q.api.get<Workload>("workload", undefined, signal),
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
  const query = useQuery({
    ...recentView,
    queryKey: [...q.identity, "reports", days],
    enabled: enabled && service,
    queryFn: ({ signal }) => q.api.get<ServiceReport>("reports", { days }, signal),
  });
  const { people, roster } = useRoster(q, true);
  const report = service && enabled && !query.isError ? query.data : undefined;
  const snapshot = team && enabled && !live.isError ? live.data : undefined;
  const totals = team ? report?.totals : undefined;
  const numbers = totals && periodStats(totals, locale, l);
  const now = snapshot && liveStats(snapshot.rows, service, locale);
  const agents = useMemo(() => {
    if (!report || !roster) return [];
    const actions = new Map(report.rows.map((row) => [row.id, row]));
    return roster.people
      .filter((p) => (team && !!report.totals) || p.id === q.userId)
      .map((p) => {
        const a = actions.get(p.id);
        return {
          ...p,
          replies: a?.replies ?? 0,
          closed: a?.closed ?? 0,
          notes: a?.notes ?? 0,
          outbound: a?.outbound ?? 0,
        };
      });
  }, [report, roster, q.userId, team]);
  const groups = useMemo(() => {
    if (!snapshot) return [];
    const teams = new Map(q.account.teams.map((t) => ["team:" + t.id, t.name]));
    const names = new Map(q.account.admins.map((a) => [a.id, a.name]));
    return snapshot.rows
      .map((r) => ({
        ...r,
        inbox: teams.get(r.team) ?? (r.team === "unassigned" ? l("unassigned") : l("inbox")),
        person: r.admin ? (names.get(r.admin) ?? l("operator")) : l("unassigned"),
        first: duration(r.medianReply == null ? null : r.medianReply * 1000, locale),
        close: duration(r.medianClose == null ? null : r.medianClose * 1000, locale),
      }))
      .sort((a, b) => b.overdue - a.overdue || b.waiting - a.waiting || b.active - a.active || b.count - a.count);
  }, [snapshot, q.account.teams, q.account.admins, l, locale]);
  const fmt = dateFormat(locale, { day: "numeric", month: "short", year: "numeric" });
  const range =
    report &&
    (report.until
      ? fmt.format(new Date(report.since)) + " – " + fmt.format(new Date(report.until))
      : l("since") + " · " + fmt.format(new Date(report.since)));
  const breakdown = usePeriodBreakdown(team ? report : undefined, locale, l);
  const handles = [...(team ? [live] : []), ...(service ? [query, people] : [])];
  const refresh = () => {
    if (enabled) for (const h of handles) if (!h.isFetching) void h.refetch();
  };
  return {
    breakdown,
    days,
    setDays,
    service,
    team,
    live,
    query,
    people,
    report,
    snapshot,
    numbers,
    now,
    groups,
    range,
    agents,
    refresh,
    busy: handles.some((h) => h.isFetching),
    confirmed: agents.some((a) => a.replies + a.notes + a.closed + a.outbound > 0),
  };
}
export type DashboardData = ReturnType<typeof useDashboard>;
