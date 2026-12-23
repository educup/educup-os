import { expect, setSystemTime, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { askedWhileQuiet, keys } from "../src/index";
import { watchChannelSync } from "../src/lib/channel-sync";
import { applyChannelEvent, emptyStreams, reconcileRuns } from "../src/realtime/streams";

function setup(upToDate?: () => boolean) {
  const snapshots: (number | undefined)[] = [];
  const calls: string[] = [];
  let reconnect = () => {};
  let subscribe = (_id: string, _quiet: boolean) => {};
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
    (missedNothing) => calls.push(missedNothing ? "nothing missed" : "messages"),
    upToDate,
  );
  return {
    calls,
    snapshots,
    stop,
    reconnect: () => reconnect(),
    confirm: (id = "c", quiet = false) => subscribe(id, quiet),
  };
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

test("a quiet channel is not read again when what the screen holds was asked for while it was quiet", async () => {
  let held = true;
  const s = setup(() => held);
  s.confirm("c", true);
  expect(s.calls).toEqual(["nothing missed"]);
  // Busy, or from a server that doesn't say: read, however lately the page was.
  s.reconnect();
  s.confirm("c");
  expect(s.calls).toEqual(["nothing missed", "snapshot", "messages"]);
  // Quiet, and the page older than that.
  held = false;
  s.reconnect();
  s.confirm("c", true);
  expect(s.calls.slice(3)).toEqual(["snapshot", "messages"]);
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(s.calls).toHaveLength(5);
  s.stop();
});

test("a page was asked for while its channel was quiet when it is on its way, or landed moments ago", async () => {
  const qc = new QueryClient();
  const list = keys.messages("o1", "c1");
  const asked = () => askedWhileQuiet(qc, "o1", "c1");
  expect(asked()).toBe(false);
  let answer = Promise.withResolvers<unknown[]>();
  const observer = new QueryObserver(qc, { queryKey: list, queryFn: () => answer.promise });
  const off = observer.subscribe(() => {});
  expect(asked()).toBe(true);
  answer.resolve([]);
  await answer.promise;
  await Bun.sleep(1);
  expect(asked()).toBe(true);
  // Marked by something it missed, then held since a while ago, then on its way again.
  void qc.invalidateQueries({ queryKey: list, refetchType: "none" });
  expect(asked()).toBe(false);
  qc.setQueryData(list, [], { updatedAt: Date.now() - 40_000 });
  expect(asked()).toBe(false);
  answer = Promise.withResolvers();
  void observer.refetch();
  expect(asked()).toBe(true);
  // A thread open beside it counts too.
  qc.setQueryData(keys.thread("o1", "c1", "m1"), [], { updatedAt: 1 });
  const thread = { queryKey: keys.thread("o1", "c1", "m1"), queryFn: () => [], staleTime: Number.POSITIVE_INFINITY };
  const offThread = new QueryObserver(qc, thread).subscribe(() => {});
  expect(asked()).toBe(false);
  offThread();
  off();
});
