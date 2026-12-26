import { getTableColumns, schema, sql } from "@agenteschat/db";

/**
 * The transcript's keys the `agent_runs_state` trigger copies to `agent_runs.state` on every write of the transcript
 * (migration 0331): where the run stands (its wait, an outage, its place in a computer's line, what it owes), all of
 * them small. Status reads and lists look at nothing else, so they never decompress the transcript, tens of KB a run.
 * Equal to the trigger's list: `run-state.test.ts` checks.
 */
export const RUN_STATE_KEYS = [
  "waitingForBrain",
  "outage",
  "roomAsk",
  "roomPeople",
  "roomAsked",
  "roomOrderSince",
  "roomWaitSince",
  "signInWait",
  "spill",
  "accountMove",
  "usageWait",
  "usagePause",
  "usageGrant",
  "catchUp",
  "catchUpTriage",
  "steeredBy",
  "answerOwed",
  "passListed",
  "requestMoot",
  "promptKey",
  "toolGroups",
  "autoModel",
] as const;

/**
 * A run's transcript for reading `RUN_STATE_KEYS` alone: its `state` copy, or, on a run whose transcript wasn't
 * written since the copy began (only finished runs), the transcript itself. Coalesce reads the transcript only then.
 * In a raw select over `agent_runs r` the same is `coalesce(r.state, r.transcript)`.
 */
export const runState = sql`coalesce(${schema.agentRuns.state}, ${schema.agentRuns.transcript})`;

const { transcript: _transcript, profiles: _profiles, ...columns } = getTableColumns(schema.agentRuns);

/** Every column of a run but its transcript and profiles, tens of KB each: what a lookup that reads neither selects. */
export const runColumns = columns;
export type RunRow = Omit<typeof schema.agentRuns.$inferSelect, "transcript" | "profiles">;

/**
 * A run its executor just wrote to, as the row says it now, without the row's transcript having to travel: `transcript`
 * is the executor's own copy, the newest there is, with the small keys others may write meanwhile (`RUN_STATE_KEYS`:
 * who steered it, a wait) as the row has them. Null when the row has no copy of those: read the whole run then.
 */
export function withOwnTranscript(
  run: typeof schema.agentRuns.$inferSelect,
  row: RunRow,
  transcript: object,
): typeof schema.agentRuns.$inferSelect | null {
  if (!row.state) return null;
  const mine: Record<string, unknown> = { ...transcript };
  for (const key of RUN_STATE_KEYS) {
    if (key in row.state) mine[key] = row.state[key];
    else delete mine[key];
  }
  return { ...run, ...row, transcript: mine };
}

/**
 * The wait (`waitingForBrain.code`) of a run an admin's pause of all agents parked: nobody is asked anything and no job
 * wakes it, only Resume (`agents-pause.ts`).
 */
export const AGENTS_PAUSED_WAIT = "agents_paused";
