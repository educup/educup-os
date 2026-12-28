import type { SidebarItem, SidebarItems, SidebarPlace, SidebarSection } from "../api/types";

/** The tools at the top of the sidebar, in their order (mirrors `SIDEBAR_ITEMS`, packages/engine/src/sidebar-items.ts). */
export const SIDEBAR_ITEMS: readonly SidebarItem[] = [
  "home",
  "waiting",
  "support",
  "apps",
  "threads",
  "agents",
  "issues",
  "missions",
  "wiki",
  "drive",
  "routines",
  "calendar",
  "team",
  "skills",
  "dashboards",
  "code",
  "taskManager",
  "appStore",
];

/** Where each tool goes for someone who never moved it. */
export const SIDEBAR_DEFAULTS: Record<SidebarItem, SidebarPlace> = {
  // Início (`/home`, ADR 0108): in sight and first, where its fixed row sat before it became a tool.
  home: "always",
  // The inbox is always in sight: the one place for what waits on the person and what is new.
  waiting: "always",
  support: "always",
  apps: "always",
  // The agents' directory (`/agents`): in sight alongside conversations.
  agents: "always",
  threads: "always",
  issues: "always",
  // The agents' missions (`/missions`): beside the tasks, where a tab of theirs led to them.
  missions: "always",
  wiki: "more",
  drive: "always",
  routines: "more",
  calendar: "more",
  team: "always",
  skills: "more",
  dashboards: "more",
  taskManager: "more",
  // Code sessions (ADR 0215): in More, and only where it has anything (`offersCode`).
  code: "more",
  // The app store (ADR 0016 addendum of 2026-12-13): in sight, after the other tools in sight, where its fixed row sat.
  appStore: "always",
};

/**
 * The same in a personal workspace (ADR 0159): the sidebar is the person's conversations, so every tool starts in More
 * and only what waits on the person comes into sight, while something does. Only what is in sight changes: every tool is still one
 * click away, and a choice the person made still wins.
 */
export const PERSONAL_SIDEBAR_DEFAULTS = {
  // Every tool in More (Code too, and only where it has anything: `offersCode`, ADR 0215)…
  ...(Object.fromEntries(SIDEBAR_ITEMS.map((id) => [id, "more"])) as Record<SidebarItem, SidebarPlace>),
  // …but the inbox, always in sight (the one place for what waits on the person and what is new), the agents'
  // directory right after it, as in a team's, and the app store's row under them, where it sat before it was a tool.
  // Início stays in More, which it headed.
  waiting: "always",
  support: "always",
  apps: "always",
  agents: "always",
  appStore: "always",
} satisfies Record<SidebarItem, SidebarPlace> as Record<SidebarItem, SidebarPlace>;

/** Where each tool goes by default in a workspace of this mode (`personal`: ADR 0159). */
export const sidebarDefaults = (personal = false) => (personal ? PERSONAL_SIDEBAR_DEFAULTS : SIDEBAR_DEFAULTS);

/**
 * The tools' default order in a personal workspace (mirrors `PERSONAL_SIDEBAR_ITEMS`, packages/engine/src/
 * sidebar-items.ts): Início first (heading More), what waits for the person, as in a team's, then the agents' directory,
 * Routines and Drive, the ones they use most, and the app store last, its row under the tools in sight.
 */
export const PERSONAL_SIDEBAR_ITEMS: readonly SidebarItem[] = [
  "home",
  "waiting",
  "support",
  "apps",
  "agents",
  "routines",
  "drive",
  "calendar",
  "issues",
  "missions",
  "threads",
  "team",
  "skills",
  "wiki",
  "dashboards",
  "code",
  "taskManager",
  "appStore",
];

/** The tools' default order in a workspace of this mode: the list's and More's. */
export const sidebarItemOrder = (personal = false) => (personal ? PERSONAL_SIDEBAR_ITEMS : SIDEBAR_ITEMS);

/**
 * Whether the apps offer Code (ADR 0215 §12): where it has anything for the person (`OrgOverview.code`: an agent that
 * programs on a computer, or an open session of theirs), or where they put it in the sidebar's list themselves.
 */
export const offersCode = (code: boolean | undefined, saved?: SidebarItems) =>
  code === true || saved?.code === "always";

/** `order` without the tools this workspace doesn't offer the person (Code, `offersCode`). */
export const offeredTools = (order: readonly SidebarItem[], code: boolean | undefined, saved?: SidebarItems) =>
  order.filter((id) => id !== "threads" && (id !== "code" || offersCode(code, saved)));

/** The tools with a count in the sidebar: only these can wait in More until there is something (`auto`). */
export const SIDEBAR_COUNTED: readonly SidebarItem[] = ["waiting", "threads"];

/** The sidebar's sections in their default order (mirrors `SIDEBAR_SECTIONS`, packages/engine/src/sidebar-items.ts). */
export const SIDEBAR_SECTIONS: readonly SidebarSection[] = ["tools", "channels", "agents", "people"];
/** The same in a personal workspace (ADR 0159): the agents before the group conversations. */
export const PERSONAL_SIDEBAR_SECTIONS: readonly SidebarSection[] = ["tools", "agents", "channels", "people"];

/** The sections' default order in a workspace of this mode. */
export const sidebarSections = (personal = false) => (personal ? PERSONAL_SIDEBAR_SECTIONS : SIDEBAR_SECTIONS);

/** `order` with `section` (a section or a tool) moved one place up (-1) or down (+1); the same order at an end. */
export function moveSection<T extends string>(order: readonly T[], section: T, by: -1 | 1): T[] {
  const next = [...order];
  const i = next.indexOf(section);
  const j = i + by;
  if (i < 0 || j < 0 || j >= next.length) return next;
  [next[i], next[j]] = [next[j] as T, section];
  return next;
}

/**
 * `order` with every tool of `base` it lacks in its default place: right after the tool it follows in `base`, or first
 * when it follows none (mirrors `withMissingTools`, packages/engine/src/sidebar-items.ts).
 */
export function withMissingTools<T extends string>(order: readonly T[], base: readonly T[]): T[] {
  const out = [...new Set(order)];
  let after = -1;
  for (const id of base) {
    const at = out.indexOf(id);
    if (at < 0) out.splice(++after, 0, id);
    else after = at;
  }
  return out;
}

/**
 * The saved order as this build can show it: only the tools it knows, with any the order lacks in its default place
 * (the mode's, `withMissingTools`). A tab left open across a deploy reads a newer server's tools, and a tool it has no
 * page for would break the sidebar.
 */
export const knownToolOrder = (saved: readonly SidebarItem[], personal = false): SidebarItem[] =>
  withMissingTools(
    saved.filter((id) => SIDEBAR_ITEMS.includes(id)),
    sidebarItemOrder(personal),
  );

export const sameOrder = (a: readonly string[], b: readonly string[]) => a.join() === b.join();

/** `order` with `item` put just before or after `target`; the same order when either isn't in it or they're one. */
export function placeTool(
  order: readonly SidebarItem[],
  item: SidebarItem,
  target: SidebarItem,
  where: "before" | "after",
): SidebarItem[] {
  if (item === target || !order.includes(item) || !order.includes(target)) return [...order];
  const rest = order.filter((x) => x !== item);
  rest.splice(rest.indexOf(target) + (where === "after" ? 1 : 0), 0, item);
  return rest;
}

/**
 * `item` one place up (-1) or down (+1) among the tools `shown` in the list: past its neighbour there, whatever sits
 * in More between them. The same order at an end.
 */
export function moveShownTool(
  order: readonly SidebarItem[],
  shown: readonly SidebarItem[],
  item: SidebarItem,
  by: -1 | 1,
): SidebarItem[] {
  const target = shown[shown.indexOf(item) + by];
  return target ? placeTool(order, item, target, by < 0 ? "before" : "after") : [...order];
}

/** Where a tool shows: the person's choice, else the default of the workspace's mode. */
export const sidebarPlace = (items: SidebarItems | undefined, item: SidebarItem, personal = false): SidebarPlace =>
  items?.[item] ?? sidebarDefaults(personal)[item];

/** In the list, else in More: `always`, or `auto` while its count is above zero. */
export const inSidebarList = (place: SidebarPlace, count: number) =>
  place === "always" || (place === "auto" && count > 0);

/**
 * The choices with one tool moved. One put back on its default (the mode's) is dropped, so `{}` is the default, and a
 * workspace that changes mode shows its new defaults for every tool the person never moved.
 */
export function withSidebarPlace(
  items: SidebarItems | undefined,
  item: SidebarItem,
  place: SidebarPlace,
  personal = false,
): SidebarItems {
  const next = { ...items };
  if (place === sidebarDefaults(personal)[item]) delete next[item];
  else next[item] = place;
  return next;
}
