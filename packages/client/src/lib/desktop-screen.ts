import type { Seat } from "./seat";
import { type SocketBase, socketUrl } from "./socket-url";

/*
 * A viewer's stream of the agent's screen (ADR 0058), with nothing of the apps' around it: the page that shows one alone
 * (`screen.html`) loads this file and not the whole client.
 */

/** What the screen shows. */
export type DesktopViewState =
  /** The socket opens, or the screen starts: opening it starts a screen that isn't running. */
  | "connecting"
  | "live"
  /** Someone else is in control: their screen stays theirs until they hand it back. */
  | "hidden"
  /** The computer is offline, or its socket is on another server (retrying). */
  | "offline"
  /** As many viewers as the screen takes, or too many opens in a minute (retrying). */
  | "busy"
  /** The computer shows as many screens as its memory allows (`desktop_busy`): "Tentar de novo". */
  | "noRoom"
  /** Its owner paused the computer: control waits for the resume (retrying). */
  | "paused"
  /** The agent or its workspace is held and its screen isn't running: nothing starts it until the hold ends. */
  | "held"
  | "forbidden"
  /** The agentes app on the computer is too old for screens. */
  | "outdated"
  /** Its switch is off on the computer, it can't run screens, or the agent may not use one. */
  | "unavailable"
  /** The computer ended the stream for good: only "Tentar de novo" opens it again. */
  | "ended";

/** How the panel opens the screen again after a close: at once, after a wait (`desktopRetryMs`), or not by itself. */
export type DesktopRetry = "now" | "later" | "never";

/** A person's stream of the desktop: watching it, or in control of it. */
export type DesktopMode = "watch" | "control";

/** Close codes of the viewer sockets; mirrors `STREAM_CLOSE` in packages/adapters/src/machine-protocol.ts. */
export const DESKTOP_CLOSE = {
  normal: 1000,
  forbidden: 4403,
  notFound: 4404,
  late: 4408,
  hidden: 4409,
  controlEnded: 4410,
  tooMany: 4429,
  refused: 4502,
  unreachable: 4503,
} as const;

/**
 * What a viewer socket's close means for the panel; `reason` is the server's (4502: the computer's error code).
 * `preview`: a browser card's view (ADR 0058 §7), which never waits on the screen by itself: only a dropped socket
 * opens it again, anything else puts the card back on its browser's frames. `full`: busy because as many people watch
 * as the screen takes (`too_many_streams`), not for too many opens in a minute or a card giving its room.
 */
export function desktopCloseState(
  code: number,
  reason = "",
  o: { preview?: boolean; tile?: boolean } = {},
): { state: DesktopViewState; retry: DesktopRetry; full?: true } {
  const next = closeState(code, reason);
  if (!o.preview) return next;
  // The screen isn't running, and a card never starts it.
  if (code === DESKTOP_CLOSE.refused && reason === "desktop_off") return { state: "ended", retry: "never" };
  return next.state === "connecting" || (o.tile && next.state === "busy") ? next : { ...next, retry: "never" };
}

function closeState(code: number, reason: string): { state: DesktopViewState; retry: DesktopRetry; full?: true } {
  switch (code) {
    // Control isn't this person's (any more): open again, now as a watcher.
    case DESKTOP_CLOSE.controlEnded:
      return { state: "connecting", retry: "now" };
    case DESKTOP_CLOSE.hidden:
      return { state: "hidden", retry: "later" };
    case DESKTOP_CLOSE.forbidden:
      // A hidden view's: its agent is on other work, which may be over already. The screen's state says when it isn't.
      if (reason === "not_shown") return { state: "connecting", retry: "later" };
      return { state: "forbidden", retry: "never" };
    case DESKTOP_CLOSE.notFound:
      return { state: "unavailable", retry: "never" };
    case DESKTOP_CLOSE.tooMany:
      if (reason === "too_many_streams") return { state: "busy", retry: "later", full: true };
      return { state: "busy", retry: "later" };
    case DESKTOP_CLOSE.unreachable:
      return { state: "offline", retry: "later" };
    case DESKTOP_CLOSE.normal:
      return { state: "ended", retry: "never" };
    case DESKTOP_CLOSE.refused:
      // An older computer refuses a screen that isn't running: the server starts it, the next try opens it.
      if (reason === "desktop_off") return { state: "connecting", retry: "later" };
      if (reason === "desktop_busy") return { state: "noRoom", retry: "never" };
      if (reason === "machine_paused") return { state: "paused", retry: "later" };
      if (reason === "held") return { state: "held", retry: "later" };
      if (reason === "runner_outdated") return { state: "outdated", retry: "never" };
      if (reason === "not_allowed" || reason === "desktop_unavailable") return { state: "unavailable", retry: "never" };
      return { state: "connecting", retry: "later" };
    // 1001 the server restarts, 1006 the network dropped, 1013 too slow, 4408 the computer was late…
    default:
      return { state: "connecting", retry: "later" };
  }
}

/**
 * Why the screen isn't open yet, said under its cover with Tentar de novo: the last try's close (`desktopOpenWhy`), or
 * `slow` once it took `DESKTOP_SLOW_MS` with no try failed.
 */
export type DesktopOpenWhy = "slow" | "late" | "dropped" | "offline" | "refused";

/** How long the screen may take to open before its cover says so: a desktop that starts takes up to 90 s. */
export const DESKTOP_SLOW_MS = 30_000;
/** Still not open this long after it began, a failed try stops the retries: only Tentar de novo opens it again. */
export const DESKTOP_GIVE_UP_MS = 120_000;

/**
 * A try to open the screen that failed (a close `desktopCloseState` retries while it shows opening or offline): its cause
 * for the cover, and whether it stops trying by itself, the screen opening since `since`. Null for any other close
 * (control changing hands, a state with its own cover).
 */
export function desktopOpenFailed(
  code: number,
  reason: string,
  since: number,
  now = Date.now(),
): { why: Exclude<DesktopOpenWhy, "slow">; gaveUp: boolean } | null {
  const next = closeState(code, reason);
  if (next.retry !== "later" || (next.state !== "connecting" && next.state !== "offline")) return null;
  const why =
    code === DESKTOP_CLOSE.late
      ? "late"
      : code === DESKTOP_CLOSE.unreachable
        ? "offline"
        : code === DESKTOP_CLOSE.refused
          ? "refused"
          : "dropped";
  return { why, gaveUp: now - since >= DESKTOP_GIVE_UP_MS };
}

/** Waits between tries to open the screen again: 1 s, then up to 10 s. */
const RETRY_MS = [1000, 2000, 5000, 10_000];
export const desktopRetryMs = (attempt: number) => RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)] ?? 10_000;

/**
 * A person's socket to the agent's desktop (raw RFB). `switches`: it takes its mode changing in place (ADR 0058 §17),
 * with `{"type":"mode"}` text frames around each new RFB session (`DesktopLink` in the web app). `preview`: a browser
 * card's view (ADR 0058 §7), which only watches and never changes mode.
 */
export function desktopSocketUrl(
  base: SocketBase,
  v: { orgId: string; agentId: string; mode: DesktopMode; switches?: boolean; preview?: boolean; seat?: Seat },
) {
  // In this order, one key at a time: an optional key may not be undefined in the address's parameters.
  const params: Record<string, string | number> = { orgId: v.orgId, agentId: v.agentId };
  if (v.seat) params.seat = v.seat;
  if (v.preview) params.preview = 1;
  else if (v.switches) params.switch = 1;
  params.mode = v.preview ? "watch" : v.mode;
  return socketUrl(base, "/api/desktop", params);
}

/** The mode a desktop socket's text frame names (`{"type":"mode","mode"}`, ADR 0058 §17); null for any other. */
export function desktopModeFrame(text: string): DesktopMode | null {
  try {
    const frame = JSON.parse(text) as { type?: unknown; mode?: unknown };
    return frame.type === "mode" && (frame.mode === "watch" || frame.mode === "control") ? frame.mode : null;
  } catch {
    return null;
  }
}

/**
 * Xvnc's MaxCutText (its default): a larger clipboard from a viewer is dropped without a word. It counts what noVNC
 * sends: UTF-8 with every line break as CRLF, and a NUL at the end. The agent's browser takes the same at most: a
 * paste goes in 10,000-character frames, and the server takes 60 frames a second.
 */
export const PASTE_MAX_BYTES = 262_144;

/** What a text takes on the desktop's clipboard, in the bytes `PASTE_MAX_BYTES` counts. */
export const pasteBytes = (text: string) =>
  new TextEncoder().encode(text.replace(/\r\n|\r|\n/g, "\r\n")).byteLength + 1;

/** How often the person in control from a call sends where their pointer is, at most (a click goes at once). */
export const PERSON_POINTER_MS = 80;

/**
 * The text frame that tells the call's others where the person in control points: `x` and `y` are shares (0 to 1) of
 * the desktop. Only on a control stream whose handoff came back with `callId`: another server closes the stream on it.
 */
export const personPointerFrame = (x: number, y: number, act: "move" | "click") =>
  JSON.stringify({ type: "pointer", x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)), act });
