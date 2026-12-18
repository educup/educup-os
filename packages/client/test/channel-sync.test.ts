import { expect, test } from "bun:test";
import { watchChannelSync } from "../src/lib/channel-sync";

function setup() {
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
    () => calls.push("snapshot"),
    () => calls.push("messages"),
  );
  return { calls, stop, reconnect: () => reconnect(), confirm: (id = "c") => subscribe(id) };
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
