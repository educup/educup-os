import { DESKTOP_CLOSE } from "./desktop-screen";
import type { Seat } from "./seat";
import { type SocketBase, socketUrl } from "./socket-url";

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
