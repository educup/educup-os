import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { recentView } from "./support-cache";
import type { OpenCase, Queue } from "./support-desk";
import type {
  Availability,
  Operator,
  Roster,
  Schedule,
  Service,
  ServiceReport,
  Summary,
  Target,
} from "./support-types";
import type { TextFor } from "./support-words";

export const defaults: Service = { automatic: true, first: 15, next: 30, resolution: 1440, capacity: 10 };
export const limits = {
  first: "firstTarget",
  next: "nextTarget",
  resolution: "resolutionTarget",
  capacity: "maxConcurrent",
} as const;
export const targets = Object.keys(limits) as (keyof typeof limits)[];
export const shiftModes = ["auto", "available", "away"] as const;
export const modes = { auto: "modeAuto", available: "modeAvailable", away: "modeAway" } as const;
const states = {
  available: "modeOnline",
  away: "modeAway",
  absent: "modeAbsent",
  offHours: "modeOffHours",
  offline: "modeOffline",
} as const;
export const statusName = (l: TextFor, p: Operator) => l(p.full ? "atCapacity" : states[p.state]);
export const ownerName = (l: TextFor, p: Operator) => p.name + " · " + statusName(l, p);
export const office = (): Schedule => ({
  days: [1, 2, 3, 4, 5],
  start: 540,
  end: 1020,
  zone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
});
export function daysOfWeek(locale: string) {
  const fmt = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
  return [1, 2, 3, 4, 5, 6, 0].map((day) => ({ day, name: fmt.format(Date.UTC(2024, 0, 7 + day)) }));
}
export const flip = (s: Schedule, day: number) => ({
  ...s,
  days: s.days.includes(day) ? s.days.filter((v) => v !== day) : [...s.days, day],
});
export const validSchedule = (s?: Schedule) => {
  if (!s) return true;
  if (!s.zone || !s.days.length || !(s.start >= 0 && s.end <= 1440 && s.end - s.start >= 30)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: s.zone });
    return true;
  } catch {
    return false;
  }
};
const two = (n: number) => String(n).padStart(2, "0");
export const formatHour = (minutes: number) =>
  minutes < 0 ? "" : two(Math.floor(minutes / 60)) + ":" + two(minutes % 60);
export const minutes = (v: string) => {
  const found = /^(\d{1,2}):([0-5]\d)$/.exec(v);
  return found ? Number(found[1]) * 60 + Number(found[2]) : -1;
};
export function useSchedule(s: Schedule, change: (next: Schedule) => void) {
  const [start, from] = useState(() => formatHour(s.start));
  const [end, to] = useState(() => formatHour(s.end));
  return {
    start,
    end,
    setStart: (v: string) => {
      from(v);
      change({ ...s, start: minutes(v) });
    },
    setEnd: (v: string) => {
      to(v);
      change({ ...s, end: minutes(v) });
    },
  };
}
function dateText(ms: number) {
  const d = new Date(ms);
  return (
    d.getFullYear() +
    "-" +
    two(d.getMonth() + 1) +
    "-" +
    two(d.getDate()) +
    "T" +
    two(d.getHours()) +
    ":" +
    two(d.getMinutes())
  );
}
function epoch(v: string) {
  const date = v.trim().replace(" ", "T");
  const time = Date.parse(date);
  return Number.isFinite(time) && dateText(time) === date ? time : 0;
}
export function useRoster(q: Queue, live = false) {
  const key = [...q.identity, "service"];
  const qc = useQueryClient();
  const people = useQuery({
    ...recentView,
    enabled: q.enabled && !q.denied && !!q.account.service,
    queryKey: key,
    queryFn: ({ signal }) => q.api.get<Roster>("service", undefined, signal),
    refetchInterval: live ? 60_000 : false,
    refetchIntervalInBackground: false,
  });
  const roster = people.isError ? undefined : people.data;
  const update = async (profile: Availability) => {
    await q.api.post("availability", profile);
    await qc.invalidateQueries({ queryKey: key });
  };
  return { roster, me: roster?.people.find((v) => v.id === q.userId), people, update };
}
export function useAvailability(profile: Availability) {
  const [mode, setMode] = useState(profile.mode);
  const [shift, setShift] = useState(profile.shift);
  const [absence, request] = useState(!!profile.absent);
  const [from, begin] = useState(() => dateText(profile.absent?.from ?? Date.now()));
  const [until, end] = useState(() => dateText(profile.absent?.until ?? Date.now() + 86400000));
  const absent = absence ? { from: epoch(from), until: epoch(until) } : undefined;
  const valid = validSchedule(shift) && (!absent || (absent.from > 0 && absent.until > absent.from));
  return {
    mode,
    setMode,
    shift,
    setShift,
    absence,
    request,
    from,
    begin,
    until,
    end,
    valid,
    profile: { mode, shift, absent },
  };
}
export function choices(q: Queue, s: Summary, people: Operator[]) {
  const transfer = !s.ownerId || s.ownerId === q.userId || q.account.policy?.deskRole === "supervisor";
  const owner = people.find((p) => p.id === s.ownerId);
  const eligible = people.filter(
    (p) => p.queues.includes(s.team) && (!p.full || p === owner) && (transfer || p.id === q.userId || p === owner),
  );
  return { transfer, owner, eligible };
}
export function useAssignment(item: OpenCase) {
  const q = item.queue;
  const { roster, people } = useRoster(q);
  const qc = useQueryClient();
  const [selected, select] = useState<string>();
  const actual = item.details?.ownerId ?? "";
  const next = selected ?? actual;
  const options = item.details
    ? choices(q, item.details, roster?.people ?? [])
    : { transfer: false, owner: undefined, eligible: [] };
  const change = async () => {
    const result = await q.api.post<Target>("owner", { userId: next || null }, item.query);
    void qc.invalidateQueries({ queryKey: [...q.identity, "service"] });
    void qc.invalidateQueries({ queryKey: [...q.identity, "queue"] });
    return result;
  };
  const canSave =
    !!roster &&
    item.permitted("triage") &&
    item.details?.state !== "closed" &&
    actual !== next &&
    (next ? options.eligible.some((v) => v.id === next) : options.transfer);
  return { ...options, actual, next, select, change, canSave, people };
}
export function useReports(q: Queue) {
  const [days, set] = useState("30");
  const query = useQuery({
    ...recentView,
    queryKey: [...q.identity, "reports", days],
    enabled: q.enabled && !q.denied && !!q.account.service,
    queryFn: ({ signal }) => q.api.get<ServiceReport>("reports", { days }, signal),
  });
  const { roster } = useRoster(q);
  const report = query.isError ? undefined : query.data;
  return {
    days,
    set,
    query,
    report,
    agents:
      roster?.people
        .map((p) => ({ ...p, activity: report?.rows.find((r) => r.id === p.id) }))
        .filter((p) => report?.totals || p.id === q.userId) ?? [],
  };
}
export const periods = ["7", "30", "90"];
const ratio = (x: number, y: number) => (y ? `${Math.round((100 * x) / y)}% (${x}/${y})` : "—");
const duration = (v: number | null) => (v == null ? "—" : Math.round(v / 6000) / 10 + " min");
export function totals(t: NonNullable<ServiceReport["totals"]>) {
  return {
    serviceCases: t.cases,
    firstMedian: duration(t.first),
    replyTargetMet: ratio(t.timely, t.replies),
    resolutionMedian: duration(t.resolution),
    resolutionTargetMet: ratio(t.onTarget, t.resolved),
    overdue: t.overdue,
    rating: t.rating == null ? "—" : t.rating.toFixed(1) + " / 5",
    ratedPositive: ratio(t.positive, t.stars),
  };
}
export function activity(p: ReturnType<typeof useReports>["agents"][number]) {
  return {
    activeWork: p.load,
    serviceReplies: p.activity?.replies ?? 0,
    notes: p.activity?.notes ?? 0,
    serviceClosed: p.activity?.closed ?? 0,
    outbound: p.activity?.outbound ?? 0,
  };
}
