import { and, type Database, eq, schema, sql } from "@agenteschat/db";
import { ValidationError } from "./errors";
import { onceInRead } from "./one-read";
import { requirePermission } from "./organizations";
import { isPersonalWorkspace } from "./workspace-mode";

const { organizationMembers } = schema;

/**
 * The tools at the top of a person's sidebar, each where they put it in this workspace
 * (`organization_members.sidebar_items`): `always` in the list, `more` only in the More menu, `auto` in the list
 * while its count is above zero and in More otherwise. An item they never moved keeps the app's default for the
 * workspace's mode (`SIDEBAR_DEFAULTS` and `PERSONAL_SIDEBAR_DEFAULTS`, packages/client/src/lib/sidebar-items.ts,
 * which mirrors these lists): only choices are stored here, so a workspace that changes mode (ADR 0159) shows the new
 * defaults for every tool nobody moved.
 */
export const SIDEBAR_ITEMS = [
  // Início (`/home`, ADR 0108): first, where its fixed row sat before it became a tool.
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
  // The app store (ADR 0016 addendum of 2026-12-13): last, so right after the tools in sight, where its fixed row sat.
  // It opens the store over the page, not a page of its own.
  "appStore",
] as const;
export type SidebarItem = (typeof SIDEBAR_ITEMS)[number];
/**
 * The tools' default order in a personal workspace (ADR 0159): Início first (in More, where its fixed line headed it),
 * what waits for the person, then the agents' directory, Routines and Drive, then what starts in More, and the app store
 * last, so its row stays under the tools in sight as before it was a tool. Mirrors `PERSONAL_SIDEBAR_ITEMS` in
 * packages/client/src/lib/sidebar-items.ts.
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
export const SIDEBAR_PLACES = ["always", "more", "auto"] as const;
export type SidebarPlace = (typeof SIDEBAR_PLACES)[number];
export type SidebarItems = Partial<Record<SidebarItem, SidebarPlace>>;

/** The items that show a count in the sidebar: only these can be `auto`. */
export const SIDEBAR_COUNTED: readonly SidebarItem[] = ["waiting", "threads"];

const isItem = (value: string): value is SidebarItem => (SIDEBAR_ITEMS as readonly string[]).includes(value);
const isPlace = (value: unknown): value is SidebarPlace =>
  typeof value === "string" && (SIDEBAR_PLACES as readonly string[]).includes(value);

/** Whether `item` may sit at `place` (`auto` only for an item with a count). */
export const sidebarPlaceAllowed = (item: SidebarItem, place: SidebarPlace) =>
  place !== "auto" || SIDEBAR_COUNTED.includes(item);

/** Only known items at a place they can take: what a row holds is never trusted as is. */
export function sidebarItemsOf(raw: unknown): SidebarItems {
  if (!raw || typeof raw !== "object") return {};
  const out: SidebarItems = {};
  for (const [key, value] of Object.entries(raw))
    if (isItem(key) && isPlace(value) && sidebarPlaceAllowed(key, value)) out[key] = value;
  return out;
}

const mine = (orgId: string, userId: string) =>
  and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, userId));

/** What the person keeps of their sidebar here: its items' places, its orders and its view, in one column. */
const myRow = (db: Database, orgId: string, userId: string): Promise<unknown> =>
  onceInRead(db, `sidebar:${orgId}:${userId}`, async () => {
    const [row] = await db
      .select({ items: organizationMembers.sidebarItems })
      .from(organizationMembers)
      .where(mine(orgId, userId));
    return row?.items;
  });

/** Where the person put each item they moved, in this workspace. */
export async function mySidebarItems(db: Database, orgId: string, userId: string): Promise<SidebarItems> {
  await requirePermission(db, userId, orgId, "read");
  return sidebarItemsOf(await myRow(db, orgId, userId));
}

/**
 * Puts one item where the person wants it in this workspace (`null`: back on its default) and leaves their other
 * choices as the row has them, so one made on another device in the meantime stays.
 */
export async function setMySidebarItem(
  db: Database,
  orgId: string,
  userId: string,
  item: SidebarItem,
  place: SidebarPlace | null,
): Promise<SidebarItems> {
  await requirePermission(db, userId, orgId, "read");
  if (!isItem(item) || (place !== null && !(isPlace(place) && sidebarPlaceAllowed(item, place))))
    throw new ValidationError(`${item} can't go to ${place}`);
  const items = organizationMembers.sidebarItems;
  const [row] = await db
    .update(organizationMembers)
    .set({
      sidebarItems:
        place === null
          ? sql`${items} - ${item}::text`
          : sql`${items} || jsonb_build_object(${item}::text, ${place}::text)`,
    })
    .where(mine(orgId, userId))
    .returning({ items });
  return sidebarItemsOf(row?.items);
}

/** Replaces the person's choices in this workspace (`{}` puts every item back on its default). */
export async function setMySidebarItems(
  db: Database,
  orgId: string,
  userId: string,
  items: SidebarItems,
): Promise<SidebarItems> {
  await requirePermission(db, userId, orgId, "read");
  const clean = sidebarItemsOf(items);
  const column = organizationMembers.sidebarItems;
  // The section order, the tools' order and the view share the row (`setMySidebarOrder`, `setMySidebarToolOrder`,
  // `setMySidebarView`) and stay.
  await db
    .update(organizationMembers)
    .set({
      sidebarItems: sql`${JSON.stringify(clean)}::jsonb || jsonb_strip_nulls(jsonb_build_object('order', ${column} -> 'order', 'tools', ${column} -> 'tools', 'view', ${column} -> 'view', 'favoriteHistory', ${column} -> 'favoriteHistory'))`,
    })
    .where(mine(orgId, userId));
  return clean;
}

/**
 * The sidebar's sections in the person's order (`order` in the same `sidebar_items` row, beside the tools' places):
 * the tools on top, the channels (with their categories), the agents (with their groups), the direct messages.
 * Mirrors `SIDEBAR_SECTIONS` in packages/client/src/lib/sidebar-items.ts.
 */
export const SIDEBAR_SECTIONS = ["tools", "channels", "agents", "people"] as const;
export type SidebarSection = (typeof SIDEBAR_SECTIONS)[number];
/**
 * The default order in a personal workspace (ADR 0159): the agents before the group conversations. Mirrors
 * `PERSONAL_SIDEBAR_SECTIONS` in packages/client/src/lib/sidebar-items.ts.
 */
export const PERSONAL_SIDEBAR_SECTIONS: readonly SidebarSection[] = ["tools", "agents", "channels", "people"];
const ORDER_KEY = "order";

/**
 * Every section exactly once, else `fallback` (the default of the workspace's mode): a stored order is never trusted
 * as is.
 */
export function sidebarOrderOf(raw: unknown, fallback: readonly SidebarSection[] = SIDEBAR_SECTIONS): SidebarSection[] {
  const list = Array.isArray(raw) ? raw : [];
  const valid =
    list.length === SIDEBAR_SECTIONS.length && SIDEBAR_SECTIONS.every((s) => list.filter((x) => x === s).length === 1);
  return valid ? (list as SidebarSection[]) : [...fallback];
}

/**
 * The defaults of the workspace's mode: what a person who never saved an order sees. Read here and not by the apps
 * alone: an order the person saved that matches another mode's default (the agents under the channels, in a personal
 * workspace) is theirs, and must not read as "never saved".
 */
async function defaultsOf(db: Database, orgId: string) {
  const personal = await isPersonalWorkspace(db, orgId);
  return {
    sections: personal ? PERSONAL_SIDEBAR_SECTIONS : SIDEBAR_SECTIONS,
    tools: personal ? PERSONAL_SIDEBAR_ITEMS : SIDEBAR_ITEMS,
  };
}

/** The person's section order in this workspace. */
export async function mySidebarOrder(db: Database, orgId: string, userId: string): Promise<SidebarSection[]> {
  await requirePermission(db, userId, orgId, "read");
  return sidebarOrderOf(
    ((await myRow(db, orgId, userId)) as Record<string, unknown> | undefined)?.[ORDER_KEY],
    (await defaultsOf(db, orgId)).sections,
  );
}

/** Saves the person's section order in this workspace (`null`: back to the default); the tools' places stay. */
export async function setMySidebarOrder(
  db: Database,
  orgId: string,
  userId: string,
  order: readonly string[] | null,
): Promise<SidebarSection[]> {
  await requirePermission(db, userId, orgId, "read");
  if (order !== null && sidebarOrderOf(order).join() !== order.join())
    throw new ValidationError("the order must list every section once");
  const items = organizationMembers.sidebarItems;
  const [row] = await db
    .update(organizationMembers)
    .set({
      sidebarItems:
        order === null
          ? sql`${items} - ${ORDER_KEY}::text`
          : sql`${items} || jsonb_build_object(${ORDER_KEY}::text, ${JSON.stringify(order)}::jsonb)`,
    })
    .where(mine(orgId, userId))
    .returning({ items });
  return sidebarOrderOf(
    (row?.items as Record<string, unknown> | undefined)?.[ORDER_KEY],
    (await defaultsOf(db, orgId)).sections,
  );
}

const TOOLS_KEY = "tools";

/**
 * `order` with every tool of `base` it lacks in its default place: right after the tool it follows in `base`, or first
 * when it follows none. A tool the app gained since the person saved their order (Agents, after the inbox) shows where
 * it would for someone who never moved anything, not at the end. Mirrors `withMissingTools` in
 * packages/client/src/lib/sidebar-items.ts.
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
 * The tools in the person's order (`tools` in the same `sidebar_items` row): the known ones as stored, each once, with
 * any tool the app gained since in its default place (`withMissingTools`, `base` the workspace's mode's order). Where
 * each shows (list or More) is its place, not this.
 */
export function sidebarToolOrderOf(raw: unknown, base: readonly SidebarItem[] = SIDEBAR_ITEMS): SidebarItem[] {
  const stored = Array.isArray(raw) ? raw.filter((x): x is SidebarItem => typeof x === "string" && isItem(x)) : [];
  return withMissingTools(stored, base);
}

/** The person's order of the tools in this workspace. */
export async function mySidebarToolOrder(db: Database, orgId: string, userId: string): Promise<SidebarItem[]> {
  await requirePermission(db, userId, orgId, "read");
  return sidebarToolOrderOf(
    ((await myRow(db, orgId, userId)) as Record<string, unknown> | undefined)?.[TOOLS_KEY],
    (await defaultsOf(db, orgId)).tools,
  );
}

/**
 * Saves the person's order of the tools in this workspace (`null`: back to the default); places and sections stay. A
 * tab left open across a deploy sends the tools it knew, so `order` goes through `sidebarToolOrderOf` and isn't refused.
 */
export async function setMySidebarToolOrder(
  db: Database,
  orgId: string,
  userId: string,
  order: readonly string[] | null,
): Promise<SidebarItem[]> {
  await requirePermission(db, userId, orgId, "read");
  const items = organizationMembers.sidebarItems;
  const [row] = await db
    .update(organizationMembers)
    .set({
      sidebarItems:
        order === null
          ? sql`${items} - ${TOOLS_KEY}::text`
          : sql`${items} || jsonb_build_object(${TOOLS_KEY}::text, ${JSON.stringify(sidebarToolOrderOf(order))}::jsonb)`,
    })
    .where(mine(orgId, userId))
    .returning({ items });
  return sidebarToolOrderOf(
    (row?.items as Record<string, unknown> | undefined)?.[TOOLS_KEY],
    (await defaultsOf(db, orgId)).tools,
  );
}

const VIEW_KEY = "view";

/** How the AGENTES section orders the agents inside each group: the workspace's order, mine first, working first. */
export const AGENT_SORTS = ["workspace", "mine", "working"] as const;
export type AgentSort = (typeof AGENT_SORTS)[number];
/** At most this many pinned rows on top of each section ("Fixar no topo"). */
export const SIDEBAR_PIN_LIMIT = 5;
export const SIDEBAR_PIN_KINDS = ["agents", "channels", "people"] as const;
export type SidebarPins = Record<(typeof SIDEBAR_PIN_KINDS)[number], string[]>;

/** At most this many favorites ("Favoritos", ADR 0260). */
export const SIDEBAR_FAVORITE_LIMIT = 50;
/** What a favorite is: `agent:<id>`, `channel:<id>` or `person:<user id>`. */
export const SIDEBAR_FAVORITE_KINDS = ["agent", "channel", "person"] as const;
/** At most this many sections per person, each with at most `SIDEBAR_SECTION_CHANNELS` channels and agents. */
export const SIDEBAR_SECTION_LIMIT = 50;
export const SIDEBAR_SECTION_CHANNELS = 500;
/** A section's name, as typed, at most this long. */
export const SIDEBAR_SECTION_NAME_MAX = 40;
/** Mensagens diretas lists everyone in the workspace (`all`) or only the people and agents I talked to (`recent`). */
export const SIDEBAR_DM_SHOWS = ["all", "recent"] as const;
export type SidebarDmShow = (typeof SIDEBAR_DM_SHOWS)[number];
/** At most this many agents hidden from one person's list. */
export const SIDEBAR_HIDDEN_LIMIT = 200;

/**
 * How the tools show on top of the one sidebar panel (ADR 0310): `list`, a row each with its icon and name, as the
 * conversations' rows (the default); `compact`, a row of icon tiles, the names in their tips; `section`, a block that
 * opens and closes, as Favoritos and Canais do.
 */
export const SIDEBAR_TOOLS_MODES = ["list", "compact", "section"] as const;
export type SidebarToolsMode = (typeof SIDEBAR_TOOLS_MODES)[number];
/**
 * The blocks of a team's sidebar panel in their default order (ADR 0310): the tools, Favoritos, Canais with the
 * person's sections, Alertas, Mensagens diretas (with "Seus agentes" and, apart, the agents), Outros canais. Mirrors
 * `SIDEBAR_BLOCKS` in packages/client/src/lib/sidebar-view.ts.
 */
export const SIDEBAR_BLOCKS = ["tools", "favorites", "channels", "alerts", "dms", "others"] as const;
export type SidebarBlock = (typeof SIDEBAR_BLOCKS)[number];

/**
 * A stored block order as this build can show it: the known blocks, each once, with any it lacks in its default place
 * (`withMissingTools`), so a block the app gains later shows where it would for someone who never moved anything.
 * Null (never saved, or not a list): the default.
 */
export function sidebarBlocksOf(raw: unknown): SidebarBlock[] | null {
  if (!Array.isArray(raw)) return null;
  const known = raw.filter((x): x is SidebarBlock => (SIDEBAR_BLOCKS as readonly unknown[]).includes(x));
  return withMissingTools(known, SIDEBAR_BLOCKS);
}

/**
 * A section of one person's sidebar (ADR 0260): its name and what it holds, in order. `channelIds` holds channel ids and,
 * for an agent, `agent:<id>`: an app built before agents could sit here finds no such channel and saves it back as it was.
 */
export interface SidebarChannelSection {
  id: string;
  name: string;
  channelIds: string[];
}

/**
 * How the person sees the sidebar and what they keep in it (`view` in the same `sidebar_items` row): the agents' order;
 * the old per-section pins (ADR 0080's "Fixar no
 * topo", read only to start `favorites`); `favorites`, Favoritos in order (`null`: never saved, the apps start it from
 * the pins); `sections`, the person's own sections (`null`: never saved, none); `dms`, who Mensagens diretas lists;
 * `hiddenAgents`, the agents they took off their list (the agent keeps working, and stays on Equipe and in search); `toolsMode`, how the tools show (ADR 0310); `blocks`, the order of a team's blocks (`null`: never saved, the
 * default).
 */
export interface SidebarView {
  agentSort: AgentSort;
  pins: SidebarPins | null;
  favorites: string[] | null;
  sections: SidebarChannelSection[] | null;
  dms: SidebarDmShow;
  toolsMode: SidebarToolsMode;
  blocks: SidebarBlock[] | null;
  hiddenAgents: string[];
}

const isId = (x: unknown): x is string => typeof x === "string" && x.length > 0 && x.length <= 64;
const ids = (raw: unknown, limit = SIDEBAR_PIN_LIMIT) =>
  Array.isArray(raw) ? [...new Set(raw.filter(isId))].slice(0, limit) : [];

const favoriteOk = (x: unknown): x is string => {
  if (typeof x !== "string") return false;
  const at = x.indexOf(":");
  return (SIDEBAR_FAVORITE_KINDS as readonly string[]).includes(x.slice(0, at)) && isId(x.slice(at + 1)) && at > 0;
};

/** Each section once, a name, each channel or agent in one section only; empty sections go (ADR 0260 §2). */
function sectionsOf(raw: unknown): SidebarChannelSection[] | null {
  if (!Array.isArray(raw)) return null;
  const seenSections = new Set<string>();
  const seenChannels = new Set<string>();
  const out: SidebarChannelSection[] = [];
  for (const s of raw) {
    if (out.length >= SIDEBAR_SECTION_LIMIT) break;
    if (!s || typeof s !== "object") continue;
    const { id, name, channelIds } = s as Record<string, unknown>;
    if (!isId(id) || seenSections.has(id) || typeof name !== "string") continue;
    const clean = name.trim().slice(0, SIDEBAR_SECTION_NAME_MAX);
    const channels = ids(channelIds, SIDEBAR_SECTION_CHANNELS).filter((c) => !seenChannels.has(c));
    if (!clean || channels.length === 0) continue;
    seenSections.add(id);
    for (const c of channels) seenChannels.add(c);
    out.push({ id, name: clean, channelIds: channels });
  }
  return out;
}

/** Only what the apps know, each list once per id and within its limit: a row is never trusted as is. */
export function sidebarViewOf(raw: unknown): SidebarView {
  const v = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const sort = (AGENT_SORTS as readonly unknown[]).includes(v.agentSort) ? (v.agentSort as AgentSort) : "workspace";
  const pins =
    v.pins && typeof v.pins === "object"
      ? (Object.fromEntries(
          SIDEBAR_PIN_KINDS.map((k) => [k, ids((v.pins as Record<string, unknown>)[k])]),
        ) as SidebarPins)
      : null;
  const favorites = Array.isArray(v.favorites)
    ? [...new Set(v.favorites.filter(favoriteOk))].slice(0, SIDEBAR_FAVORITE_LIMIT)
    : null;
  const dms = (SIDEBAR_DM_SHOWS as readonly unknown[]).includes(v.dms) ? (v.dms as SidebarDmShow) : "all";
  const toolsMode = (SIDEBAR_TOOLS_MODES as readonly unknown[]).includes(v.toolsMode)
    ? (v.toolsMode as SidebarToolsMode)
    : "list";
  return {
    agentSort: sort,
    pins,
    favorites,
    sections: sectionsOf(v.sections),
    dms,
    toolsMode,
    blocks: sidebarBlocksOf(v.blocks),
    hiddenAgents: ids(v.hiddenAgents, SIDEBAR_HIDDEN_LIMIT),
  };
}

/** The person's sidebar view in this workspace. */
export async function mySidebarView(db: Database, orgId: string, userId: string): Promise<SidebarView> {
  await requirePermission(db, userId, orgId, "read");
  return sidebarViewOf(((await myRow(db, orgId, userId)) as Record<string, unknown> | undefined)?.[VIEW_KEY]);
}

type FavoriteChange = { key: string; action: "add" | "remove" | "move"; before?: string | null | undefined };

function changeFavorite(view: SidebarView, op: FavoriteChange) {
  if (!favoriteOk(op.key) || (op.before != null && !favoriteOk(op.before)))
    throw new ValidationError("Invalid favorite");
  const pins = view.pins;
  const list =
    view.favorites ??
    (pins
      ? [
          ...pins.agents.map((id) => `agent:${id}`),
          ...pins.people.map((id) => `person:${id}`),
          ...pins.channels.map((id) => `channel:${id}`),
        ]
      : []);
  const index = list.indexOf(op.key);
  if (op.action === "add") {
    if (index >= 0) return;
    if (list.length >= SIDEBAR_FAVORITE_LIMIT) throw new ValidationError("Too many favorites");
    return [...list, op.key];
  }
  if (index < 0) return;
  const rest = list.filter((key) => key !== op.key);
  if (op.action === "remove") return rest;
  const at = op.before == null ? rest.length : rest.indexOf(op.before);
  if (at < 0 || at === index) return;
  rest.splice(at, 0, op.key);
  return rest;
}

/** Serialize edits on the membership so two devices cannot overwrite each other's changes. */
export async function setMySidebarView(
  db: Database,
  orgId: string,
  userId: string,
  view: Partial<SidebarView>,
  favorite?: FavoriteChange,
  device: "mobile" | "desktop" | "web" | "unknown" = "unknown",
): Promise<SidebarView> {
  await requirePermission(db, userId, orgId, "read");
  const items = organizationMembers.sidebarItems;
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ items }).from(organizationMembers).where(mine(orgId, userId)).for("update");
    if (!row) throw new ValidationError("Missing membership");
    const data = row.items as Record<string, unknown>;
    const stored = sidebarViewOf(data?.[VIEW_KEY]);
    const given = Object.fromEntries(Object.entries(view).filter(([, value]) => value !== undefined));
    const clean = sidebarViewOf({ ...stored, ...given });
    const patch: Record<string, unknown> = { [VIEW_KEY]: clean };
    const favorites = favorite && changeFavorite(stored, favorite);
    if (favorite && favorites) {
      clean.favorites = favorites;
      // Keep provenance private to this membership. Never retain UA strings or hardware identifiers.
      const previous = Array.isArray(data?.favoriteHistory) ? data.favoriteHistory.slice(-49) : [];
      patch.favoriteHistory = [
        ...previous,
        { key: favorite.key, action: favorite.action, device, at: new Date().toISOString() },
      ];
    }
    await tx
      .update(organizationMembers)
      .set({ sidebarItems: sql`${items} || ${JSON.stringify(patch)}::jsonb` })
      .where(mine(orgId, userId));
    return clean;
  });
}
