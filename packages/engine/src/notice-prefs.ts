import { and, type Database, eq, schema, sql } from "@agenteschat/db";
import type { NotificationActor, NotificationKind } from "./notifications";
import { requirePermission } from "./organizations";

const { organizationMembers, pushDevices } = schema;

/**
 * What reaches a person's devices as a notification (ADR 0071 §8): the phone's and the browser's pushes and the
 * desktop app's banners. Kinds come in categories the person reads, each on or off per person in each workspace
 * (`organization_members.notice_prefs`). The inbox keeps everything either way. The defaults are what pushed
 * before anyone could choose.
 */
export const NOTICE_CATEGORIES = [
  "waiting",
  "waitingEmail",
  "replies",
  "mentions",
  "agentMentions",
  "agentCalls",
  "threads",
  "tasks",
  "routines",
  "computers",
  "reactions",
  "alerts",
] as const;
export type NoticeCategory = (typeof NOTICE_CATEGORIES)[number];

/** The kinds of each category. Anything waiting on the person is `waiting`, whatever its kind. */
export const NOTICE_KINDS: Record<NoticeCategory, readonly NotificationKind[]> = {
  waiting: ["approval", "agent_question", "browser_handoff", "secret_request", "join_request"],
  waitingEmail: [],
  replies: ["agent_reply", "run_failed"],
  agentMentions: [],
  agentCalls: [],
  mentions: ["mention", "dm", "call_incoming", "call_missed"],
  threads: ["thread_reply"],
  tasks: ["issue_assigned", "issue_comment", "issue_status"],
  routines: [
    "mission_stopped",
    "routine_failed",
    "routine_paused",
    "routine_stalled",
    "agent_unreached",
    "routine_waiting_plan",
    "widget_alert",
  ],
  computers: [
    "machine_connected",
    "computer_ready",
    "plan_reset_unknown",
    "device.in_use",
    "device.waiting",
    "agents_no_internet",
    "computer_disk_full",
  ],
  reactions: ["reaction"],
  // An alerts channel's rule that names the person (ADR 0308).
  alerts: ["alert"],
};

export const NOTICE_DEFAULTS: Record<NoticeCategory, boolean> = {
  waiting: true,
  waitingEmail: true,
  replies: true,
  mentions: true,
  agentMentions: true,
  agentCalls: true,
  threads: false,
  tasks: false,
  routines: true,
  computers: true,
  reactions: false,
  alerts: true,
};

type NoticePrefKey = NoticeCategory | "mentionsAndRequestsOnly";
export type NoticePrefs = Partial<Record<NoticePrefKey, boolean>>;

const isCategory = (value: unknown): value is NoticeCategory =>
  typeof value === "string" && (NOTICE_CATEGORIES as readonly string[]).includes(value);

/** The category a notification falls in; null for kinds that never notify a device (the inbox shows them). */
export function noticeCategoryOf(
  kind: string,
  waiting: boolean,
  actors: readonly NotificationActor[] = [],
  latest?: { onBehalfOf?: unknown },
): NoticeCategory | null {
  if (waiting) return "waiting";
  if ((kind === "mention" || kind === "dm") && actors[0]?.type === "agent" && !latest?.onBehalfOf)
    return "agentMentions";
  return NOTICE_CATEGORIES.find((c) => (NOTICE_KINDS[c] as readonly string[]).includes(kind)) ?? null;
}

/** The person's choice for a category. Who turned mentions off when they held the agents' too hears neither. */
export const noticeCategoryOn = (prefs: NoticePrefs, category: NoticeCategory): boolean =>
  prefs[category] ?? (category === "agentMentions" ? prefs.mentions : undefined) ?? NOTICE_DEFAULTS[category];

/** The outage of a runner a person connected, where someone can act on the notice. */
export const CONNECTED_COMPUTER_OUTAGE = "machine_offline";

export function notificationAlertsOn(prefs: NoticePrefs, row: NoticeRow): boolean {
  if ((row.kind === "computer_down" || row.kind === "computer_back") && typeof row.latest?.deviceAlert === "boolean")
    return !prefs.mentionsAndRequestsOnly && (prefs.computers ?? true) && row.latest.deviceAlert;
  if (
    !prefs.mentionsAndRequestsOnly &&
    row.kind === "computer_down" &&
    row.latest?.reason === CONNECTED_COMPUTER_OUTAGE
  )
    return prefs.computers ?? NOTICE_DEFAULTS.computers;
  return noticeOn(prefs, row);
}

/** Whether this notification reaches the person's devices, given their choices. */
interface NoticeRow {
  kind: string;
  waiting: boolean;
  actors?: readonly NotificationActor[];
  latest?: {
    onBehalfOf?: unknown;
    deviceAlert?: unknown;
    reason?: unknown;
    mentioned?: unknown;
    focusOnly?: unknown;
    [key: string]: unknown;
  };
}
export function noticeOn(prefs: NoticePrefs, row: NoticeRow): boolean;
export function noticeOn(prefs: NoticePrefs, kind: string, waiting: boolean, latest?: Record<string, unknown>): boolean;
export function noticeOn(
  prefs: NoticePrefs,
  value: string | NoticeRow,
  wait = false,
  detail?: Record<string, unknown>,
): boolean {
  const { kind, waiting, latest, actors } =
    typeof value === "string" ? { kind: value, waiting: wait, latest: detail, actors: undefined } : value;
  // They chose the time themselves: it is told whatever they turned off.
  if (kind === "message_reminder") return true;
  // An alert a channel's rule sends to the person by name or role (ADR 0308) is addressed to them, like a mention: it
  // still reaches them in this mode, unless they turned Alerts off.
  if (prefs.mentionsAndRequestsOnly)
    return (
      waiting ||
      kind === "mention" ||
      kind === "issue_assigned" ||
      latest?.mentioned === true ||
      (kind === "alert" && (prefs.alerts ?? NOTICE_DEFAULTS.alerts))
    );
  if (latest?.focusOnly === true) return false;
  const category = noticeCategoryOf(kind, waiting, actors, latest);
  return category !== null && noticeCategoryOn(prefs, category);
}

/** Only known categories with a boolean: what a row holds is never trusted as is. */
export function noticePrefsOf(raw: unknown): NoticePrefs {
  if (!raw || typeof raw !== "object") return {};
  const out: NoticePrefs = {};
  for (const [key, value] of Object.entries(raw)) {
    if ((isCategory(key) || key === "mentionsAndRequestsOnly") && typeof value === "boolean") out[key] = value;
  }
  return out;
}

export async function readNoticePrefs(db: Database, orgId: string, userId: string): Promise<NoticePrefs> {
  const [row] = await db
    .select({ prefs: organizationMembers.noticePrefs })
    .from(organizationMembers)
    .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, userId)));
  return noticePrefsOf(row?.prefs);
}

export interface NoticePrefsView {
  mentionsAndRequestsOnly: boolean;
  categories: { id: NoticeCategory; on: boolean }[];
  /** The person's phones that get pushes (the phone app, any workspace): the settings say where they arrive. */
  phones: number;
}

/** The person's choices in this workspace, every category in order, and how many phones they have. */
export async function noticePrefsView(db: Database, orgId: string, userId: string): Promise<NoticePrefsView> {
  await requirePermission(db, userId, orgId, "read");
  const prefs = await readNoticePrefs(db, orgId, userId);
  const [phones] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(pushDevices)
    .where(and(eq(pushDevices.userId, userId), sql`${pushDevices.platform} <> 'web'`));
  return {
    mentionsAndRequestsOnly: prefs.mentionsAndRequestsOnly ?? false,
    categories: NOTICE_CATEGORIES.map((id) => ({ id, on: noticeCategoryOn(prefs, id) })),
    phones: phones?.n ?? 0,
  };
}

/** Sets one switch for the person in this workspace (one key of the row's JSON). */
export async function setNoticePref(
  db: Database,
  orgId: string,
  userId: string,
  key: NoticePrefKey,
  on: boolean,
): Promise<NoticePrefsView> {
  await requirePermission(db, userId, orgId, "read");
  const changes =
    key === "mentions"
      ? sql`jsonb_build_object('agentMentions', coalesce(${organizationMembers.noticePrefs}->'agentMentions', ${organizationMembers.noticePrefs}->'mentions', 'true'::jsonb))`
      : sql`'{}'::jsonb`;
  await db
    .update(organizationMembers)
    .set({
      noticePrefs: sql`${organizationMembers.noticePrefs} || ${changes} || jsonb_build_object(${key}::text, ${on}::boolean)`,
    })
    .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, userId)));
  return noticePrefsView(db, orgId, userId);
}
