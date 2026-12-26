import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useApi } from "../api/context";
import { ApiError } from "../api/http";
import { keys } from "../api/keys";
import type { AgentHolds, BrowserHandoff, DesktopPictureView, DesktopStatus } from "../api/types";
import { handoffScreen } from "../browser/handoffs";
import { DESKTOP_CLOSE, type DesktopMode, type DesktopViewState } from "../lib/desktop-screen";
import { edit, optimistic } from "../lib/optimistic";
import { type Seat, screenId } from "../lib/seat";
import { useSeat } from "../lib/seat-context";
import { type SocketBase, socketUrl } from "../realtime/connection";

export * from "../lib/desktop-screen";

/**
 * The agent's screen in the apps (ADR 0058): what the dialog's screen shows, the
 * viewer sockets' addresses, and what each of their close codes means.
 */

/** What `GET …/desktop`'s `reason` means for the screen. */
export function desktopReasonState(reason: string | null): "offline" | "outdated" | "unavailable" {
  if (reason === "offline" || reason === "other_server") return "offline";
  if (reason === "runner_outdated") return "outdated";
  return "unavailable";
}

/**
 * What the screen shows before any socket opens, from its state; null: open it (a screen that isn't running
 * starts on its first viewer).
 */
export function desktopStatusState(status: DesktopStatus, userId: string): DesktopViewState | null {
  if (!status.available) return desktopReasonState(status.reason);
  if (status.controllerUserId && status.controllerUserId !== userId && !status.controlShared) return "hidden";
  // A held agent's screen that runs may be watched; one that doesn't isn't started until the hold ends.
  if (status.held && !status.running) return "held";
  return null;
}

/**
 * Whether helping with `h` happens on the agent's whole screen: a request on the screen itself, or one in its browser
 * whose window is on that screen (`status.handoff` is the same one) for someone who may drive the screen. Who may only
 * drive the browser helps in its page.
 */
export function drivesOnDesktop(
  h: Pick<BrowserHandoff, "id" | "screen">,
  status: Partial<Pick<DesktopStatus, "available" | "canControl" | "handoff">> | null | undefined,
): boolean {
  if (handoffScreen(h) === "desktop") return true;
  return status?.available === true && status.canControl === true && status.handoff?.id === h.id;
}

/** Control while the handoff holding the desktop is this person's and they help there (`drivesOnDesktop`). */
export function desktopMode(
  status: Pick<DesktopStatus, "handoff" | "available" | "canControl">,
  userId: string,
): DesktopMode {
  const h = status.handoff;
  return h?.status === "active" && h.controllerUserId === userId && drivesOnDesktop(h, status) ? "control" : "watch";
}

/** Why this person drives only the agent's browser, not its whole computer (`controlRefusal`), as its words' key. */
export const browserOnlyWhy = (status: Pick<DesktopStatus, "controlRefusal"> | null | undefined) =>
  status?.controlRefusal === "owner_plan"
    ? ("desktop.browserOnly.plan" as const)
    : status?.controlRefusal === "role"
      ? ("desktop.browserOnly.role" as const)
      : ("desktop.browserOnly.other" as const);

/**
 * "Quer assumir o controle?" over the agent's screen while watching, on the web and the phone. `browser`: this person
 * may take the agent's browser where its screen isn't theirs; `working`: the agent is at work and pauses for it.
 */
export function askControlWords(
  status: Pick<DesktopStatus, "canControl" | "controlRefusal"> | null | undefined,
  browser: boolean,
  working: boolean,
) {
  const mayTake = Boolean(status?.canControl) || browser;
  const browserOnly = !status?.canControl && browser;
  return {
    mayTake,
    browserOnly,
    title: !mayTake
      ? ("desktop.ask.watching" as const)
      : browserOnly
        ? ("desktop.ask.titleBrowser" as const)
        : ("desktop.ask.title" as const),
    help: browserOnly ? browserOnlyWhy(status) : mayTake && working ? ("desktop.ask.working" as const) : null,
  };
}

/**
 * Which way control is switching over the last picture, or null: the person's own step on its way (`taking`,
 * `returning`), or the screen's session (`session`, null until one opens) still in the other mode than `mode`.
 */
export function desktopSwitch(s: {
  taking: boolean;
  returning: boolean;
  mode: DesktopMode;
  session: DesktopMode | null;
}): "taking" | "returning" | null {
  if (s.taking || (s.mode === "control" && s.session === "watch")) return "taking";
  if (s.returning || (s.mode === "watch" && s.session === "control")) return "returning";
  return null;
}

/**
 * The agent's screen as this person sees it; `poll`: ask again this often (nothing else says when it is handed back).
 * `wake`: a view that opens the computer, which wakes one in standby, so it asks afresh as it opens. Everything else (a
 * card, a header, a profile) only peeks.
 */
export const useDesktopStatus = (
  orgId: string,
  agentId: string,
  options: { enabled?: boolean; poll?: number | false; wake?: boolean } = {},
) => {
  const api = useApi();
  const seat = useSeat(agentId);
  return useQuery({
    queryKey: keys.agentDesktop(orgId, screenId(agentId, seat)),
    queryFn: () => api.desktop.status(orgId, agentId, seat, !options.wake),
    ...(options.wake ? { refetchOnMount: "always" as const } : {}),
    enabled: options.enabled ?? true,
    retry: false,
    refetchInterval: options.poll ?? false,
  });
};

/**
 * Whether this person may open the agent's computer, as its screen's state says: not one they only see on the agent's
 * tile in a call (`viaCall`).
 */
export const opensComputer = (status: Pick<ReturnType<typeof useDesktopStatus>, "isSuccess" | "data">) =>
  status.isSuccess && status.data?.viaCall !== true;

/** The other half: they may not (a 403), or see it only through a call. False while it isn't known. */
export const refusesComputer = (status: Pick<ReturnType<typeof useDesktopStatus>, "error" | "data">) =>
  (status.error instanceof ApiError && status.error.status === 403) || status.data?.viaCall === true;

/**
 * The screen as every view but a call's tile has it: one this person sees only there (`browser_only`, though it can
 * show) can't be shown, and they keep the agent's browser.
 */
export const desktopOffCall = (status: DesktopStatus | undefined): DesktopStatus | null =>
  status?.reason === "browser_only"
    ? { ...status, available: false, running: false, controllerUserId: null, controlShared: false }
    : (status ?? null);

/**
 * What the agent keeps running on its computer (ADR 0176), for whoever may watch it (403 otherwise); a `machine.holds`
 * event asks again.
 */
export const useAgentHolds = (orgId: string, agentId: string, options: { enabled?: boolean } = {}) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.agentHolds(orgId, agentId),
    queryFn: () => api.desktop.holds(orgId, agentId),
    enabled: options.enabled ?? true,
    retry: false,
  });
};

/**
 * A person's Stop on one of them: it leaves the list at once (a refusal puts it back), and the list is read again
 * however it went. Its caller says a failure.
 */
export function useStopHold(orgId: string, agentId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (holdId: string) => api.desktop.stopHold(orgId, agentId, holdId),
    ...optimistic(qc, (holdId: string) => [
      edit<AgentHolds>(keys.agentHolds(orgId, agentId), (view) => ({
        ...view,
        holds: view.holds.filter((h) => h.id !== holdId),
      })),
    ]),
    onSettled: () => void qc.invalidateQueries({ queryKey: keys.agentHolds(orgId, agentId) }),
  });
}

/** How often the picture of an agent's computer is asked again while it works there. */
export const PICTURE_WORKING_MS = 5_000;
/** While nothing moves there, there is no picture to show, or it is the last one kept. */
export const PICTURE_IDLE_MS = 30_000;

export const pictureRefreshMs = (working: boolean, last: DesktopPictureView | undefined) =>
  working && last?.picture && !last.picture.kept ? PICTURE_WORKING_MS : PICTURE_IDLE_MS;

/**
 * The last picture of the agent's computer, never a stream: its screen now where one runs, else the last one kept of
 * its browser. Asking starts and wakes nothing. Null for a person who may no longer watch it. `once`: as a view opens,
 * not again.
 */
export const useDesktopPicture = (
  orgId: string,
  agentId: string,
  options: { enabled: boolean; working?: boolean; once?: boolean },
): DesktopPictureView["picture"] => {
  const api = useApi();
  const seat = useSeat(agentId);
  const q = useQuery({
    queryKey: keys.agentDesktopPicture(orgId, screenId(agentId, seat)),
    queryFn: () => api.desktop.picture(orgId, agentId, seat),
    enabled: options.enabled,
    retry: false,
    refetchInterval: (q) => (options.once ? false : pictureRefreshMs(options.working === true, q.state.data)),
  });
  // React Query keeps the last good answer past a refusal.
  const lost = q.error instanceof ApiError && (q.error.status === 403 || q.error.status === 404);
  return lost ? null : (q.data?.picture ?? null);
};

// ── The browser card on the agent's screen (ADR 0058 §7) ─────────────────────

/** How long a card's screen stays open after it leaves the view (the browser stream's own linger). */
export const SCREEN_LINGER_MS = 10_000;
/**
 * After the card's screen gave up, frames this long at most unless the status changes first; doubled each time it
 * gives up again on the same status (a cause that lasts: the screen full, the computer failing), up to
 * `SCREEN_REFUSAL_MAX_MS`.
 */
export const SCREEN_REFUSAL_MS = 120_000;
export const SCREEN_REFUSAL_MAX_MS = 900_000;

/** How long frames win after the card's screen gave up for the `n`-th time in a row on one status (from 0). */
export const screenRefusalMs = (n: number) => Math.min(SCREEN_REFUSAL_MS * 2 ** n, SCREEN_REFUSAL_MAX_MS);

/**
 * Whether the browser card shows the agent's whole screen instead of its browser's frames (ADR 0058 §7): its browser
 * runs on that screen, which runs and this person may watch now, and they hold neither the screen nor the browser
 * (whoever holds it drives on the frames, whose watch keeps their control alive). A card never starts a screen.
 */
export function browserShowsDesktop(
  status: DesktopStatus | null | undefined,
  o: { userId: string; holdsBrowser: boolean },
): boolean {
  return (
    !!status &&
    status.browserOnDesktop === true &&
    status.running &&
    !o.holdsBrowser &&
    status.controllerUserId !== o.userId &&
    desktopStatusState(status, o.userId) === null
  );
}

/** What of the status, once changed, lets a card that gave up try the screen again. */
export const browserScreenKey = (s: DesktopStatus) =>
  [s.available, s.running, s.startedAt, s.browserOnDesktop === true, s.controllerUserId, s.reason].join("|");

/** A card's screen in any state but these went back to frames. */
export const previewGivesUp = (state: DesktopViewState) => state !== "connecting" && state !== "live";

export interface BrowserScreen {
  /** Show the screen (and watch no frames). */
  desktop: boolean;
  /**
   * The viewer may be open now: `desktop` and on screen, or within `SCREEN_LINGER_MS` of leaving it, and the card of
   * this agent shown last in this app.
   */
  connect: boolean;
  /** The status answered or failed, or isn't asked: the frames path may start. */
  settled: boolean;
  status: ReturnType<typeof useDesktopStatus>;
  /**
   * The embedded viewer's state: a `previewGivesUp` one puts the card on frames until the key changes or the refusal
   * ends.
   */
  report: (state: DesktopViewState) => void;
}

/**
 * Which of one agent's cards shows its screen: one viewer per agent in this app (ADR 0058 §7), as its frames are one
 * watch. The card shown last wins; the others keep the screen's place until it leaves.
 */
const screenClaims = new Map<string, symbol[]>();
const claimListeners = new Set<() => void>();

function setScreenClaim(agentId: string, token: symbol, on: boolean) {
  const list = (screenClaims.get(agentId) ?? []).filter((t) => t !== token);
  if (on) list.push(token);
  if (list.length) screenClaims.set(agentId, list);
  else screenClaims.delete(agentId);
  for (const listener of claimListeners) listener();
}

function subscribeClaims(listener: () => void) {
  claimListeners.add(listener);
  return () => {
    claimListeners.delete(listener);
  };
}

/** True while `on`, and for `ms` after it turns false. */
function useLinger(on: boolean, ms: number) {
  const [kept, setKept] = useState(on);
  useEffect(() => {
    if (on) {
      setKept(true);
      return;
    }
    const timer = setTimeout(() => setKept(false), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return on || kept;
}

/**
 * The browser card's choice between the agent's whole screen and its browser's frames (ADR 0058 §7), on the web and
 * the phone. `shown`: the card is on the person's screen (the viewer opens only then, and lingers a little after);
 * `poll`: ask the status again every 30 s (by default while shown); `holdsBrowser`: this person holds its browser.
 */
export function useBrowserScreen(
  orgId: string,
  agentId: string,
  o: { enabled: boolean; userId: string; shown: boolean; holdsBrowser: boolean; poll?: boolean },
): BrowserScreen {
  const status = useDesktopStatus(orgId, agentId, {
    enabled: o.enabled,
    poll: o.enabled && (o.poll ?? o.shown) ? PICTURE_IDLE_MS : false,
  });
  // A status that now fails for lack of access (or of the agent) shows nothing: React Query keeps the last good one.
  const lost = status.error instanceof ApiError && (status.error.status === 403 || status.error.status === 404);
  const data = lost ? undefined : status.data;
  const key = data ? browserScreenKey(data) : null;
  const keyRef = useRef(key);
  keyRef.current = key;
  const [refusal, setRefusal] = useState<{ key: string; at: number; n: number } | null>(null);
  const [, setTick] = useState(0);
  const refusalMs = refusal ? screenRefusalMs(refusal.n) : 0;
  const refused = refusal !== null && refusal.key === key && Date.now() - refusal.at < refusalMs;
  useEffect(() => {
    if (!refused || !refusal) return;
    // The refusal ends by itself: render again then, so the card tries the screen once more.
    const timer = setTimeout(() => setTick((n) => n + 1), Math.max(0, refusal.at + refusalMs - Date.now()));
    return () => clearTimeout(timer);
  }, [refused, refusal, refusalMs]);
  const report = useCallback((state: DesktopViewState) => {
    const current = keyRef.current;
    // Live again: the next refusal waits the shortest time.
    if (state === "live") setRefusal(null);
    else if (current !== null && previewGivesUp(state)) {
      setRefusal((was) => ({ key: current, at: Date.now(), n: was?.key === current ? was.n + 1 : 0 }));
    }
  }, []);
  const desktop = o.enabled && browserShowsDesktop(data, o) && !refused;
  const near = useLinger(o.shown, SCREEN_LINGER_MS);
  const wants = desktop && near;
  const [token] = useState(() => Symbol("screen"));
  useEffect(() => {
    if (!wants) return;
    setScreenClaim(agentId, token, true);
    return () => setScreenClaim(agentId, token, false);
  }, [wants, agentId, token]);
  const claimant = useSyncExternalStore(
    subscribeClaims,
    () => screenClaims.get(agentId)?.at(-1) ?? null,
    () => null,
  );
  return {
    desktop,
    connect: wants && claimant === token,
    settled: !o.enabled || status.isSuccess || status.isError,
    status,
    report,
  };
}

// ── A terminal on the agent's computer (ADR 0058 §6) ─────────────────────────

/** A terminal's size, inclusive (mirror of `STREAM_LIMITS.cols` and `.rows` in `@agenteschat/adapters`). */
export const TERMINAL_SIZE = { cols: [20, 400], rows: [5, 200] } as const;

/** A size the server takes: it refuses a terminal of any other, and closes one resized out of it. */
export function terminalSize(cols: number, rows: number) {
  const within = (n: number, [min, max]: readonly [number, number]) =>
    Math.min(max, Math.max(min, Number.isFinite(n) ? Math.floor(n) : min));
  return { cols: within(cols, TERMINAL_SIZE.cols), rows: within(rows, TERMINAL_SIZE.rows) };
}

/**
 * A person's socket to a terminal as the agent: the shell's bytes both ways, binary; text frames `resize` out, and
 * `exit` and `cwd_ignored` in. `session`: a code session's, started in its worktree (ADR 0215).
 */
export function terminalSocketUrl(
  base: SocketBase,
  v: { orgId: string; agentId: string; cols: number; rows: number; session?: string; seat?: Seat; keep?: string },
) {
  // One key at a time: an optional key may not be undefined in the address's parameters.
  const params: Record<string, string | number> = { orgId: v.orgId, agentId: v.agentId, cols: v.cols, rows: v.rows };
  if (v.session) params.session = v.session;
  if (v.seat) params.seat = v.seat;
  // The terminal's name: its shell stays for whoever comes back with it (a page read again).
  if (v.keep) params.keep = v.keep;
  return socketUrl(base, "/api/terminal", params);
}

/**
 * What a terminal shows once its socket closed. `ended`: its shell ended (or was ended); `screening`: this server opens
 * no terminal (ADR 0076 §7); `forbidden`: only who may drive the computer opens one; `outdated`: the app on the computer
 * is too old; `unavailable`: no terminal for this agent there (its switch off, a computer that can't run one, no
 * computer); `sessionFull`, `ownFull` and `machineFull`: a cap the computer met (ADR 0215 §4), the session's
 * terminals, the agent's own folder's, or every terminal on the computer (`TERMINAL_CAPS`); `failed`: anything else, a
 * dropped connection among them.
 */
export type TerminalEnd =
  | "ended"
  | "screening"
  | "forbidden"
  | "offline"
  | "outdated"
  | "unavailable"
  | "busy"
  | "sessionFull"
  | "ownFull"
  | "machineFull"
  | "paused"
  | "failed";

/**
 * The terminal caps the computer keeps (mirror of `STREAM_LIMITS.terminalsPerSession`, `.terminalsPerAgent` and
 * `.terminalsPerMachine` in `@agenteschat/adapters`, from protocol 107), for the words only: the computer counts, and
 * a close's reason says which cap it met (ADR 0215 §4).
 */
export const TERMINAL_CAPS = { session: 3, own: 3, computer: 10 } as const;

/** The values a terminal's end words take (`{{max}}`: the cap it met); none for any other state. */
export function terminalEndParams(end: string): { max?: number } {
  if (end === "sessionFull") return { max: TERMINAL_CAPS.session };
  if (end === "ownFull") return { max: TERMINAL_CAPS.own };
  if (end === "machineFull") return { max: TERMINAL_CAPS.computer };
  return {};
}

/** What a terminal socket's close means (`reason`: the server's, or the computer's error code). */
export function terminalCloseState(code: number, reason = ""): TerminalEnd {
  switch (code) {
    case DESKTOP_CLOSE.normal:
      return "ended";
    case DESKTOP_CLOSE.forbidden:
      // Signed out, or a workspace closed meanwhile, is no question of the computer.
      return reason === "forbidden" ? "forbidden" : "failed";
    case DESKTOP_CLOSE.notFound:
      return reason === "no_terminal" ? "screening" : "unavailable";
    case DESKTOP_CLOSE.tooMany:
      // Which of a computer's caps a terminal counted by group met (ADR 0215 §4); an older computer's, or too many
      // opens in a minute, stays busy.
      if (reason === "terminals_session_full") return "sessionFull";
      if (reason === "terminals_own_full") return "ownFull";
      if (reason === "terminals_machine_full") return "machineFull";
      return "busy";
    case DESKTOP_CLOSE.unreachable:
      return "offline";
    case DESKTOP_CLOSE.refused:
      if (reason === "runner_outdated") return "outdated";
      if (reason === "machine_paused") return "paused";
      if (reason === "not_allowed" || reason === "terminal_unavailable") return "unavailable";
      return "failed";
    default:
      return "failed";
  }
}

/**
 * What a terminal's text frame says: its shell ended (`exit`), or its computer, too old for the folder asked, started
 * it in the agent's folder (`cwd_ignored`, ADR 0215); null for any other.
 */
export function terminalFrame(text: string): "exit" | "moved" | "cwd_ignored" | null {
  try {
    const type = (JSON.parse(text) as { type?: unknown }).type;
    return type === "exit" || type === "moved" || type === "cwd_ignored" ? type : null;
  } catch {
    return null;
  }
}
