import { expect, setSystemTime, test } from "bun:test";
import { watchChannelSync } from "../src/lib/channel-sync";
import { applyChannelEvent, emptyStreams, reconcileRuns } from "../src/realtime/streams";

function setup() {
  const snapshots: (number | undefined)[] = [];
  const calls: string[] = [];
  let reconnect = () => {};
  let subscribe = (_id: string) => {};
  const stop = watchChannelSync(
    {
      onReconnect(fn) {
        reconnect = fn;
        return () => {
          reconnect = () => {};
        };
      },
      onSubscribed(fn) {
        subscribe = fn;
        return () => {
          subscribe = () => {};
        };
      },
    },
    "c",
    (since) => {
      snapshots.push(since);
      calls.push("snapshot");
    },
    () => calls.push("messages"),
  );
  return { calls, snapshots, stop, reconnect: () => reconnect(), confirm: (id = "c") => subscribe(id) };
}

test("one snapshot per prompt confirmation, including reconnects, and none after leaving", async () => {
  const s = setup();
  s.confirm("other");
  expect(s.calls).toEqual([]);
  s.confirm();
  s.reconnect();
  s.confirm();
  expect(s.calls).toEqual(["snapshot", "messages", "snapshot", "messages"]);
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(s.calls).toHaveLength(4);
  s.reconnect();
  s.stop();
  s.confirm();
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(s.calls).toHaveLength(4);
});

test("without a timely confirmation HTTP still works and a late confirmation closes the gap", async () => {
  const s = setup();
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(s.calls).toEqual(["snapshot"]);
  s.confirm();
  expect(s.calls).toEqual(["snapshot", "snapshot", "messages"]);
  s.stop();
});

test("a fallback cannot erase a live run received in the same millisecond as opening", async () => {
  const now = 10000;
  setSystemTime(new Date(now));
  const s = setup();
  try {
    const live = applyChannelEvent(
      emptyStreams,
      { type: "agent.run", channelId: "c", threadId: "m-1", agentId: "ada", runId: "r", status: "running" },
      now,
    );
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(s.snapshots).toHaveLength(1);
    const kept = reconcileRuns(live, "c", [], now + 250, s.snapshots[0]);
    expect(kept.runs.r).toBeDefined();
    s.confirm();
    expect(reconcileRuns(kept, "c", [], now + 300, s.snapshots[1]).runs.r).toBeUndefined();
  } finally {
    s.stop();
    setSystemTime();
  }
});
