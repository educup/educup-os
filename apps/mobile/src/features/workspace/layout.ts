export const destinations = {
  home: "/home",
  chats: "/",
  activity: "/activity",
  agents: "/agents",
  more: "/more",
  threads: "/conversations/threads",
  tasks: "/issues",
  missions: "/conversations/missions",
  calendar: "/calendar",
  drive: "/drive",
  wiki: "/wiki",
  dashboards: "/dashboards",
  store: "/connectors/store",
  settings: "/settings",
  search: "/search",
} as const;
export type Destination = keyof typeof destinations;
export const tabs = ["home", "chats", "activity", "agents", "more"] as const;
export const sections = [
  "overview",
  "upcoming",
  "working",
  "tasks",
  "widgets",
  "favorites",
  "documents",
  "routines",
  "brief",
  "ask",
  "attention",
  "recent",
] as const;
export type Section = (typeof sections)[number];
export interface Preferences {
  tabs: (typeof tabs)[number][];
  sections: Section[];
  hidden: Section[];
  hideHome?: boolean;
  start: Destination | "last";
}
function ordered<T extends string>(saved: unknown, defaults: readonly T[]) {
  const valid = Array.isArray(saved) ? saved.filter((x): x is T => defaults.includes(x)) : [];
  return [...new Set([...valid, ...defaults])];
}
export function parsePreferences(raw: string | null): Preferences {
  let value: Partial<Preferences> = {};
  try {
    value = JSON.parse(raw || "{}") ?? {};
  } catch {}
  const start =
    value.start === "threads" ? "activity" : value.start === "home" && value.hideHome === true ? "chats" : value.start;
  return {
    ...(value.hideHome === true ? { hideHome: true } : {}),
    tabs: ordered(value.tabs, tabs),
    sections: ordered(value.sections, sections),
    hidden:
      !Array.isArray(value.hidden) && !Array.isArray(value.sections)
        ? ["attention", "recent", "brief"]
        : ordered(value.hidden, sections).filter(
            (s) =>
              (s === "brief" && !(Array.isArray(value.sections) && value.sections.includes(s))) ||
              (Array.isArray(value.hidden) && value.hidden.includes(s)),
          ),
    start: typeof start === "string" && (start === "last" || Object.hasOwn(destinations, start)) ? start : "chats",
  };
}
export const sectionAt = (path: string | null) =>
  (Object.keys(destinations) as Destination[]).find((d) => destinations[d] === path);
export function initialPage(start: Preferences["start"], last: string | null, path: string, external: boolean) {
  if (path !== "/" || external) return null;
  const route = destinations[start === "last" ? (sectionAt(last) ?? "chats") : start];
  return route === "/" ? null : route;
}
/** Hold only a plain cold launch until its chosen destination is active or the native lookup finishes. */
export function holdForStart(
  start: Preferences["start"],
  last: string | null,
  path: string,
  eligible: boolean,
  fromPush: boolean,
  done: boolean,
) {
  return !done && eligible && initialPage(start, last, path, fromPush) !== null;
}
export function move<T>(items: T[], i: number, direction: number) {
  const result = items.slice();
  const item = result[i];
  if (item !== undefined && i + direction >= 0 && i + direction < items.length) {
    result.splice(i, 1);
    result.splice(i + direction, 0, item);
  }
  return result;
}
