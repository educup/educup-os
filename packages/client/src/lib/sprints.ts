import type { IssueSprintRef, ProjectSprints } from "../api/types";

/** A sprint's name and dates hold at most this (mirror of packages/engine/src/issue-sprints.ts). */
export const SPRINT_NAME_MAX = 80;
export const SPRINT_DAYS_MAX = 366;

/** Where a sprint is from today: GitHub's `@previous`, `@current` and `@next`. */
export type SprintMark = "previous" | "current" | "next";

type Days = Pick<IssueSprintRef, "startDate" | "days">;
const DAY_MS = 86_400_000;
const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY_MS;
const dayText = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);

/** The day it is where the person is, `YYYY-MM-DD`. */
export const localDay = (now = new Date()) =>
  dayText(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY_MS);

/** Its last day. */
export const sprintEnd = (s: Days) => dayText(dayNumber(s.startDate) + s.days - 1);
/** The day after its last one: where the next sprint starts with no break between them. */
export const sprintAfter = (s: Days) => dayText(dayNumber(s.startDate) + s.days);

export const bySprintStart = (a: Pick<Days, "startDate">, b: Pick<Days, "startDate">) =>
  a.startDate.localeCompare(b.startDate);

/** The sprint `day` falls in, the last one before it and the first one after it. In a break there is no current one. */
export function sprintsAround<S extends Days>(sprints: readonly S[], day = localDay()) {
  const at = dayNumber(day);
  const sorted = [...sprints].sort(bySprintStart);
  const start = (s: S) => dayNumber(s.startDate);
  return {
    previous: sorted.filter((s) => start(s) + s.days <= at).at(-1) ?? null,
    current: sorted.find((s) => start(s) <= at && at < start(s) + s.days) ?? null,
    next: sorted.find((s) => start(s) > at) ?? null,
  };
}

/** Where the sprints beside today are, by sprint id: each project has its own current one. */
export function sprintMarks(projects: readonly ProjectSprints[], day = localDay()) {
  const marks = new Map<string, SprintMark>();
  for (const p of projects) {
    const around = sprintsAround(p.sprints, day);
    for (const mark of ["previous", "current", "next"] as const) {
      const sprint = around[mark];
      if (sprint) marks.set(sprint.id, mark);
    }
  }
  return marks;
}

/**
 * The sprints a task may be moved to: the last finished one, the current one and every one to come, the current first
 * of all. `keep`: the one it is in, however old, so the picker names it.
 */
export function pickableSprints(sprints: readonly IssueSprintRef[], keep?: IssueSprintRef | null, day = localDay()) {
  const { previous, current } = sprintsAround(sprints, day);
  const at = dayNumber(day);
  const coming = sprints.filter((s) => dayNumber(s.startDate) > at).sort(bySprintStart);
  const list = [current, ...coming, previous].filter((s): s is IssueSprintRef => s !== null);
  return keep && !list.some((s) => s.id === keep.id) ? [...list, keep] : list;
}

/** Its days in the reader's language: "Dec 21 – 27". */
export function sprintDates(s: Days, locale: string, day = localDay()) {
  const from = new Date(dayNumber(s.startDate) * DAY_MS);
  const to = new Date((dayNumber(s.startDate) + s.days - 1) * DAY_MS);
  const thisYear = [from, to].every((d) => d.getUTCFullYear() === Number(day.slice(0, 4)));
  const format = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    ...(thisYear ? {} : { year: "numeric" }),
    timeZone: "UTC",
  });
  // The phone's engine has no `formatRange`.
  return typeof format.formatRange === "function"
    ? format.formatRange(from, to)
    : `${format.format(from)} – ${format.format(to)}`;
}

/** The sprint after these: as long as the last one, right after it, its name's number one more ("Sprint 26.51"). */
export function followingSprint(sprints: readonly Omit<IssueSprintRef, "id">[], fallback: string, day = localDay()) {
  const last = [...sprints].sort(bySprintStart).at(-1);
  if (!last) return { name: `${fallback} 1`, startDate: day, days: 7 };
  const name = /\d+$/.test(last.name)
    ? last.name.replace(/\d+$/, (n) => String(Number(n) + 1).padStart(n.length, "0"))
    : `${last.name} 2`;
  return { name, startDate: sprintAfter(last), days: last.days };
}
