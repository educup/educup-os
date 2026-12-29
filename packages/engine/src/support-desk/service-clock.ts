import { z } from "zod";
import type { Subject } from "./normalize";

const minute = 60_000;
const day = 1440 * minute;
const zone = z
  .string()
  .min(1)
  .max(80)
  .refine((v) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: v });
      return true;
    } catch {
      return false;
    }
  });
export const schedule = z
  .object({
    zone,
    days: z
      .array(z.number().int().min(0).max(6))
      .min(1)
      .max(7)
      .refine((d) => new Set(d).size === d.length),
    start: z.number().int().min(0).max(1439),
    end: z.number().int().min(1).max(1440),
  })
  .strict()
  .refine((v) => v.end - v.start >= 30);
export type Schedule = z.infer<typeof schedule>;
const minutes = z.number().int().min(1).max(10_080);
export const serviceConfig = z
  .object({
    automatic: z.boolean(),
    first: minutes,
    next: minutes,
    resolution: minutes,
    capacity: z.number().int().min(1).max(100),
    hours: schedule.optional(),
    since: z.number().int().positive().optional(),
  })
  .strict();
export type Service = z.infer<typeof serviceConfig>;
export const availability = z
  .object({
    mode: z.enum(["auto", "available", "away"]),
    shift: schedule.optional(),
    absent: z
      .object({ from: z.number().int().positive(), until: z.number().int().positive() })
      .strict()
      .refine((r) => r.until > r.from)
      .optional(),
  })
  .strict();
export type Availability = z.infer<typeof availability>;

const zones = new Map<string, Intl.DateTimeFormat>();
function local(ms: number, zone: string) {
  let fmt = zones.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    if (zones.size >= 64) zones.clear();
    zones.set(zone, fmt);
  }
  const values: Record<string, number> = {};
  for (const p of fmt.formatToParts(ms)) if (p.type !== "literal") values[p.type] = Number(p.value);
  return Date.UTC(
    Number(values.year),
    Number(values.month) - 1,
    Number(values.day),
    Number(values.hour),
    Number(values.minute),
  );
}
// Walk civil days, not machine-local dates. A gap begins at the first real minute
// after the jump. In an overlap use the first start and the last end.
const boundaries = new Map<string, number>();
function boundary(wall: number, zone: string, end: boolean) {
  const key = zone + "/" + wall + "/" + end;
  const prior = boundaries.get(key);
  if (prior !== undefined) return prior;
  const before = wall - day,
    after = wall + day;
  const a = wall - (local(before, zone) - before);
  const b = wall - (local(after, zone) - after);
  const av = local(a, zone) === wall;
  const bv = local(b, zone) === wall;
  let result: number;
  if (av && bv) result = end ? Math.max(a, b) : Math.min(a, b);
  else if (av || bv) result = av ? a : b;
  else {
    let lo = Math.min(a, b),
      hi = Math.max(a, b);
    while (hi - lo > minute) {
      const mid = lo + Math.floor((hi - lo) / (2 * minute)) * minute;
      if (local(mid, zone) < wall) lo = mid;
      else hi = mid;
    }
    result = hi;
  }
  if (boundaries.size > 4096) boundaries.clear();
  boundaries.set(key, result);
  return result;
}
const always = (h: Schedule) => h.days.length === 7 && h.start === 0 && h.end === 1440;
function* windows(start: number, h: Schedule) {
  const first = Math.floor(local(start, h.zone) / day) * day;
  // The largest target is one week and the smallest schedule is 30 minutes/week.
  let last = start;
  for (let date = first; date < first + 2400 * day; date += day) {
    if (!h.days.includes(new Date(date).getUTCDay())) continue;
    const open = Math.max(last, boundary(date + h.start * minute, h.zone, false));
    const close = boundary(date + h.end * minute, h.zone, true);
    if (close > open) {
      yield { open, close };
      last = close;
    }
  }
}
export function working(ms: number, h?: Schedule) {
  if (!h || always(h)) return true;
  const here = local(ms, h.zone);
  const value = (here % day) / minute;
  return h.days.includes(new Date(here).getUTCDay()) && value >= h.start && value < h.end;
}
export function workingTime(start: number, end: number, h?: Schedule) {
  if (end <= start) return 0;
  if (!h || always(h)) return end - start;
  let time = 0;
  for (const w of windows(start, h)) {
    if (w.open >= end) return time;
    time += Math.min(end, w.close) - w.open;
    if (w.close >= end) return time;
  }
  return time;
}
export function workingDue(from: number, remaining: number, h?: Schedule) {
  if (remaining <= 0) return from;
  if (!h || always(h)) return from + remaining;
  for (const w of windows(from, h)) {
    if (w.close - w.open >= remaining) return w.open + remaining;
    remaining -= w.close - w.open;
  }
  throw new Error("Service target exceeds calendar bounds");
}
export function status(day: Availability, now: number, active: boolean, config: Service) {
  if (day.absent && day.absent.from <= now && now < day.absent.until) return "absent";
  if (day.mode === "away") return "away";
  if (!active) return "offline";
  if (day.mode !== "available" && (!working(now, config.hours) || !working(now, day.shift))) return "offHours";
  return "available";
}
export type Clock = {
  phase: "first" | "next" | "paused" | "resolved" | "unknown";
  opened: number;
  running: number | null;
  accrued: number;
  waiting: number | null;
  human: number | null;
  responded: number | null;
  firstMs: number | null;
  replies: number;
  onTime: number;
  closed: number | null;
};
export const asClock = (v: unknown): Clock | null => (v && typeof v === "object" && "phase" in v ? (v as Clock) : null);
const ms = (epoch: number | null | undefined) => (epoch ? epoch * 1000 : null);
export function updateClock(
  previous: Clock | null,
  item: Subject,
  c: Service,
  now: number,
  claim = false,
): Clock | null {
  if (item.kind !== "conversation") return null;
  const created = ms(item.created);
  const observed = ms(item.updated) ?? now;
  const source = item.initial;
  const inbound =
    ms(item.waiting) ??
    ms(item.lastContact) ??
    (source && ["lead", "user", "contact"].includes(source.role) ? created : null);
  const admin = ms(item.lastAdmin) ?? ms(item.firstAdmin);
  const closed = item.state === "closed";
  const paused = item.state === "snoozed";
  const active = !!inbound && (!admin || inbound > admin);
  const floor = c.since ?? 0;
  if (!previous && !claim && (!inbound || inbound < floor || closed)) return null;
  const opened = Math.max(floor, previous?.opened ?? (claim ? now : (inbound ?? created ?? observed)));
  const clock: Clock = previous
    ? { ...previous }
    : {
        phase: "unknown",
        opened,
        running: null,
        accrued: 0,
        waiting: null,
        human: null,
        responded: null,
        firstMs: null,
        replies: 0,
        onTime: 0,
        closed: null,
      };
  const stop = (time: number) => {
    if (clock.running !== null) clock.accrued += workingTime(clock.running, Math.max(clock.running, time), c.hours);
    clock.running = null;
  };
  if (admin && (!clock.human || admin > clock.human)) {
    if (clock.waiting && admin >= clock.waiting) {
      const took = workingTime(clock.waiting, admin, c.hours);
      clock.responded = took;
      if (!clock.human) clock.firstMs = took;
      clock.onTime += Number(took <= (clock.human ? c.next : c.first) * minute);
      clock.replies++;
    }
    clock.waiting = null;
    clock.human = admin;
    stop(admin);
  }
  if (closed || paused) {
    const at = Math.max(opened, (closed ? ms(item.lastClose) : null) ?? observed);
    stop(at);
    clock.phase = closed ? "resolved" : "paused";
    clock.closed = closed ? at : null;
    clock.waiting = null;
  } else if (active && inbound) {
    // Additional customer messages cannot reset a pending response target.
    const start = Math.max(
      opened,
      inbound,
      previous?.phase === "resolved" || previous?.phase === "paused" ? Math.min(now, observed) : 0,
    );
    clock.phase = clock.human ? "next" : "first";
    clock.running ??= start;
    clock.waiting ??= start;
    clock.closed = null;
  } else {
    stop(admin ?? observed);
    clock.phase = admin ? "paused" : "unknown";
    clock.waiting = null;
    clock.closed = null;
  }
  return clock;
}
export function deadlines(clock: Clock | null, c: Service) {
  return {
    slaDueAt: clock?.waiting
      ? new Date(workingDue(clock.waiting, (clock.phase === "first" ? c.first : c.next) * minute, c.hours))
      : null,
    resolutionDueAt: clock?.running
      ? new Date(workingDue(clock.running, c.resolution * minute - clock.accrued, c.hours))
      : null,
  };
}
