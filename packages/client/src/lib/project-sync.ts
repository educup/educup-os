/** How a project stands with GitHub, for the small mark beside it on the tasks' screen: the web's and the phone's. */

export type ProjectSyncState = "loading" | "working" | "paused" | "attention" | "off";

/**
 * Each state's own shape, a line to draw on a disc in a box of 12: it reads without its color. None while GitHub hasn't
 * answered.
 */
export const SYNC_SHAPES: Record<Exclude<ProjectSyncState, "loading">, string> = {
  working: "m3.5 6.2 1.8 1.8 3.3-4",
  paused: "M4.6 4v4M7.4 4v4",
  attention: "M6 3v3.4M6 8.6v.1",
  off: "M3.8 6h4.4",
};

export interface ProjectSync {
  state: ProjectSyncState;
  /** What it says in full, as keys of the words: how it is, then which way it syncs. */
  says: SyncWord[];
  repositories: string[];
}

type SyncWord =
  | "common.loading"
  | "githubApp.notConnected"
  | "githubApp.syncTitles.failed"
  | "githubApp.state_active"
  | "githubApp.syncTitles.once";

type Read = { state?: string; mode?: string; repositories?: string[] };

/**
 * `indicator` (who may connect it reads it, `useProjectIndicator`) and `board` (its private board, `usePrivateBoard`):
 * undefined while GitHub is still answering, null when there is none. Null: nothing for this person to see.
 */
export function projectSync(
  manager: boolean,
  indicator: (Read & { failed?: boolean }) | null | undefined,
  board: (Read & { items: readonly { repository: string }[] }) | null | undefined,
): ProjectSync | null {
  if (!manager && !board) return null;
  if (!indicator && !board) {
    // GitHub answers in seconds: until it has, the project isn't "not connected".
    const pending = indicator === undefined || board === undefined;
    return {
      state: pending ? "loading" : "off",
      says: [pending ? "common.loading" : "githubApp.notConnected"],
      repositories: [],
    };
  }
  const state = indicator?.state ?? board?.state ?? "active";
  const mode = indicator?.mode ?? board?.mode;
  const word = indicator?.failed ? "githubApp.syncTitles.failed" : `githubApp.state_${state}`;
  return {
    state: indicator?.failed
      ? "attention"
      : state === "paused"
        ? "paused"
        : state === "disconnected"
          ? "off"
          : "working",
    says: [word, ...(mode ? [`githubApp.syncTitles.${mode}`] : [])] as SyncWord[],
    repositories: board
      ? board.repositories?.length
        ? board.repositories
        : [...new Set(board.items.map((i) => i.repository))]
      : (indicator?.repositories ?? []),
  };
}
