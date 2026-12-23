import { expect, setSystemTime, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { type ApiClient, askedWhileQuiet, keys, type Message, messagesQuery, threadMessagesQuery } from "../src/index";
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
  s.confirm("c", true);
  expect(s.calls.slice(3)).toEqual(["snapshot", "messages"]);
  // Quiet, and the page read lately, but the socket had gone: a reaction or who read what may have come meanwhile.
  held = true;
  s.reconnect();
  s.confirm("c", true);
  expect(s.calls.slice(5)).toEqual(["snapshot", "messages"]);
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(s.calls).toHaveLength(7);
  s.stop();
});

test("a page was asked for while its channel was quiet: by when it left, whatever came to it since", async () => {
  const qc = new QueryClient();
  const list = keys.messages("o1", "c1");
  let answer = Promise.withResolvers<Message[]>();
  const api = { chat: { messages: () => answer.promise } } as unknown as ApiClient;
  const asked = () => askedWhileQuiet(qc, "o1", "c1");
  const land = async () => {
    answer.resolve([]);
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  try {
    setSystemTime(new Date("2026-12-23T10:00:00Z"));
    const later = (seconds: number) => setSystemTime(new Date(Date.now() + seconds * 1000));
    expect(asked()).toBe(false);
    const observer = new QueryObserver(qc, messagesQuery(api, "o1", "c1"));
    const off = observer.subscribe(() => {});
    expect(asked()).toBe(true);
    await land();
    expect(asked()).toBe(true);
    // Marked by something it missed, then on its way again.
    void qc.invalidateQueries({ queryKey: list, refetchType: "none" });
    expect(asked()).toBe(false);
    answer = Promise.withResolvers();
    void observer.refetch();
    expect(asked()).toBe(true);
    // The phone slept for an hour with that read on its way: neither on its way nor landed just now does it count.
    later(3600);
    expect(asked()).toBe(false);
    await land();
    expect(asked()).toBe(false);
    // Nor does a message of mine put in the list make it a page just read.
    qc.setQueryData(list, []);
    expect(asked()).toBe(false);
    // A thread open beside it counts too.
    answer = Promise.withResolvers();
    void observer.refetch();
    expect(asked()).toBe(true);
    qc.setQueryData(keys.thread("o1", "c1", "m1"), []);
    const thread = { ...threadMessagesQuery(api, "o1", "c1", "m1"), staleTime: Number.POSITIVE_INFINITY };
    const offThread = new QueryObserver(qc, thread).subscribe(() => {});
    expect(asked()).toBe(false);
    offThread();
    off();
  } finally {
    setSystemTime();
    qc.clear();
  }
});

test("a vote still open or a live block in it: read again, however quiet, for nobody says what changed there", () => {
  const qc = new QueryClient();
  const asked = (kind: string, closedAt: string | null = null) => {
    const shows = { id: "m1", meta: { artifacts: [{ id: "f1", version: 1 }] } } as unknown as Message;
    const api = { chat: { messages: () => new Promise<Message[]>(() => {}) } } as unknown as ApiClient;
    qc.setQueryData(keys.messages("o1", "c1"), [shows], { updatedAt: 1 });
    qc.setQueryData(keys.artifact("o1", "f1", 1), { id: "f1", kind });
    qc.setQueryData(keys.poll("o1", "f1"), { id: "f1", votes: [], closedAt });
    const off = new QueryObserver(qc, messagesQuery(api, "o1", "c1")).subscribe(() => {});
    const quiet = askedWhileQuiet(qc, "o1", "c1");
    off();
    qc.clear();
    return quiet;
  };
  expect(asked("poll")).toBe(false);
  expect(asked("block")).toBe(false);
  // A closed vote, an answered card (the answer is a message) and a file say it, or don't change.
  expect(asked("poll", "2026-12-23T10:00:00Z")).toBe(true);
  expect(asked("choices")).toBe(true);
  expect(asked("file")).toBe(true);
});
