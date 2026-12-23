import { expect, test } from "bun:test";
import { applyChannelEvent, emptyStreams, FINISHED_KEPT, runsInChannel } from "../src/realtime/streams";

type StreamEvent = Parameters<typeof applyChannelEvent>[1];

const event = (type: string, run: number) =>
  ({
    type,
    channelId: "c1",
    threadId: null,
    agentId: "a1",
    runId: `run-${run}`,
    status: "done",
  }) as unknown as StreamEvent;

test("a day of runs leaves only the latest ones remembered, and a late event of one of them brings no row back", () => {
  let state = emptyStreams;
  const runs = FINISHED_KEPT * 3;
  for (let n = 1; n <= runs; n++) {
    state = applyChannelEvent(state, event("agent.thinking", n));
    state = applyChannelEvent(state, event("run.finished", n));
  }
  const kept = Object.keys(state.finished);
  expect(kept).toHaveLength(FINISHED_KEPT);
  expect(kept.at(0)).toBe(`run-${runs - FINISHED_KEPT + 1}`);
  expect(kept.at(-1)).toBe(`run-${runs}`);
  state = applyChannelEvent(state, { ...event("agent.delta", runs - 100), delta: "late" } as unknown as StreamEvent);
  expect(runsInChannel(state, "c1")).toEqual([]);
});
