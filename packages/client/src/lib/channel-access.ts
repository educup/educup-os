import type { ChannelInput } from "../api/types";

/** Who may join a channel (ADR 0125): anyone in the workspace, only who is added, or the people of some roles. */
export type ChannelAccessMode = "public" | "private" | "roles";
export interface ChannelAccess {
  mode: ChannelAccessMode;
  roleIds: string[];
}

type Visible = { visibility: string; audienceRoleIds?: readonly string[]; seenAsAdmin?: boolean };

const limited = (c: Visible) => c.visibility === "private" && (c.audienceRoleIds?.length ?? 0) > 0;

export const accessOf = (c: Visible): ChannelAccess => ({
  mode: c.visibility === "public" ? "public" : limited(c) ? "roles" : "private",
  roleIds: limited(c) ? [...(c.audienceRoleIds ?? [])] : [],
});

/** "Departamentos ou cargos" needs a role picked before it means anything. */
export const accessValid = (a: ChannelAccess) => a.mode !== "roles" || a.roleIds.length > 0;

/** What the server takes for it; a public channel drops its roles on its own. */
export const accessInput = (a: ChannelAccess): Pick<ChannelInput, "visibility" | "audienceRoleIds"> =>
  a.mode === "public"
    ? { visibility: "public" }
    : { visibility: "private", audienceRoleIds: a.mode === "roles" ? a.roleIds : [] };

/**
 * Whether I may join a channel I see and am not in: public, limited to roles, which the server shows only to their
 * people, or any for an administrator (ADR 0151).
 */
export const joinable = (c: Visible & { isMember: boolean }) =>
  !c.isMember && (c.visibility === "public" || limited(c) || c.seenAsAdmin === true);

/** The person's choice that hides channels they see only as an administrator (`ChatPrefs.hideAdminChannels`). */
type ViewPrefs = { hideAdminChannels?: boolean } | null | undefined;

/** Whether "Hide private channels I'm not in" is on (ADR 0151 addendum of 2026-12-14). */
export const hidesAdminChannels = (prefs: ViewPrefs) => prefs?.hideAdminChannels === true;

/**
 * Whether the view filter hides this channel: it's on, and I see the channel only as an administrator (private, not in
 * it, not in its roles). A view filter: the channel still opens from a link, and the server allows what it allowed.
 */
export const hiddenAsAdmin = (c: { seenAsAdmin?: boolean }, prefs: ViewPrefs) =>
  hidesAdminChannels(prefs) && c.seenAsAdmin === true;

/**
 * The channels I browse (sidebar, palette, pickers, `#`): all of them, less the ones the view filter hides. `keep`: ids
 * a picker already holds (a routine's channel, say), shown even when hidden so editing never drops them.
 */
export const browsableChannels = <T extends { id: string; seenAsAdmin?: boolean }>(
  list: readonly T[] | undefined,
  prefs: ViewPrefs,
  keep: readonly string[] = [],
) =>
  hidesAdminChannels(prefs)
    ? (list ?? []).filter((c) => c.seenAsAdmin !== true || keep.includes(c.id))
    : [...(list ?? [])];

/** How many channels the view filter hides now: the "N hidden channels" hint. */
export const adminHiddenCount = (list: readonly { seenAsAdmin?: boolean }[] | undefined, prefs: ViewPrefs) =>
  hidesAdminChannels(prefs) ? (list ?? []).filter((c) => c.seenAsAdmin === true).length : 0;
