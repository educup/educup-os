import { afterEach, expect, mock, setSystemTime, test } from "bun:test";
import {
  type ApiClient,
  askedWhileQuiet,
  keys,
  type Message,
  messagesQuery,
  NETWORK_CHANGED_PONG_MS,
  outbox,
} from "@agenteschat/client";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import "./app-state";

/** The ways in and out a phone has and the web doesn't: another network, a frozen app, a notification, a kill. */
let tell: (state: { type?: string; isConnected?: boolean }) => void = () => {};
mock.module("expo-network", () => ({
  addNetworkStateListener: (listener: typeof tell) => {
    tell = listener;
    return {
      remove: () => {
        tell = () => {};
      },
    };
  },
  getNetworkStateAsync: async () => ({ isConnected: true }),
}));
const { checkOnNetworkChange } = await import("../src/lib/network-change");
const { readPushedPlace } = await import("../src/lib/push-fresh");
const { uploaded, uploadIdOf } = await import("../src/features/files/upload-id");
const { catchUpQueries } = await import("../src/providers/query");

const text = (id: string, at: string) => ({ id, channelId: "c1", body: id, meta: {}, createdAt: at }) as Message;
const turns = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

afterEach(() => {
  setSystemTime();
});

test("on another network, or back on one, the socket is checked at once and given little time; the same one said again isn't", () => {
  const asked: (number | undefined)[] = [];
  const off = checkOnNetworkChange({ checkAlive: (within) => void asked.push(within) });
  tell({ type: "WIFI", isConnected: true });
  tell({ type: "WIFI", isConnected: true });
  expect(asked).toEqual([NETWORK_CHANGED_PONG_MS]);
  tell({ type: "CELLULAR", isConnected: true });
  expect(asked).toHaveLength(2);
  // In the lift: nothing to check until there is a network, the same one or not.
  tell({ type: "NONE", isConnected: false });
  expect(asked).toHaveLength(2);
  tell({ type: "CELLULAR", isConnected: true });
  expect(asked).toHaveLength(3);
  off();
  tell({ type: "WIFI", isConnected: true });
  expect(asked).toHaveLength(3);
});

test("a read the system froze in the background lands an hour later: joined by the catch-up, and never taken for a page just read", async () => {
  setSystemTime(new Date("2026-12-23T10:00:00Z"));
  const qc = new QueryClient();
  const answer = Promise.withResolvers<Message[]>();
  const api = { chat: { messages: () => answer.promise } } as unknown as ApiClient;
  const off = new QueryObserver(qc, messagesQuery(api, "o1", "c1")).subscribe(() => {});
  // Home with the read on its way; back at eleven, where the server says the channel has been quiet for a minute.
  setSystemTime(new Date("2026-12-23T11:00:00Z"));
  void catchUpQueries(qc, true);
  answer.resolve([text("m1", "2026-12-23T09:59:00Z")]);
  await turns();
  expect(qc.getQueryData<Message[]>(keys.messages("o1", "c1"))?.map((m) => m.id)).toEqual(["m1"]);
  // Something was said at half past ten: the conversation still reads what it missed.
  expect(askedWhileQuiet(qc, "o1", "c1")).toBe(false);
  off();
  qc.clear();
});

test("a tapped notification: its conversation is read again as it opens, however lately it was, and only that one", async () => {
  const qc = new QueryClient();
  let reads = 0;
  const api = { chat: { messages: async () => [text(`m${++reads}`, "2026-12-23T10:00:00Z")] } } as unknown as ApiClient;
  for (const channel of ["c1", "c2"])
    qc.setQueryData(keys.messages("o1", channel), [text("m0", "2026-12-23T09:59:00Z")]);
  readPushedPlace(qc, { orgId: "o1", channelId: "c1", messageId: "m1" });
  expect(qc.getQueryState(keys.messages("o1", "c2"))?.isInvalidated).toBe(false);
  const off = new QueryObserver(qc, messagesQuery(api, "o1", "c1")).subscribe(() => {});
  await turns();
  expect(qc.getQueryData<Message[]>(keys.messages("o1", "c1"))?.map((m) => m.id)).toEqual(["m1"]);
  // Tapped with that conversation on screen under the lock screen: now.
  readPushedPlace(qc, { orgId: "o1", dmId: "c1" });
  await turns();
  expect(reads).toBe(2);
  // One about no conversation (a routine, a device) reads nothing.
  readPushedPlace(qc, { orgId: "o1", routineId: "r1" });
  await turns();
  expect(reads).toBe(2);
  off();
  qc.clear();
});

test("the system closes the app with a message on its way: the next launch sends it, as the same message", () => {
  let file = "[]";
  const store = {
    read: () => file,
    write: (value: string) => {
      file = value;
    },
  };
  const qc = new QueryClient();
  const stop = outbox.keep(qc, store);
  outbox.sending("o1", {
    ...text("local-k1", "2026-12-23T10:00:00Z"),
    author: { type: "person", id: "u1" },
    clientId: "k1",
    local: "pending",
  } as Message);
  const left = file;
  // The app is gone, with nothing said to it. Its next launch reads the file.
  stop();
  outbox.remove("k1");
  file = left;
  const stopAgain = outbox.keep(new QueryClient(), store);
  expect(outbox.of("o1").map((m) => [m.clientId, m.local])).toEqual([["k1", "failed"]]);
  outbox.remove("k1");
  expect(file).toBe("[]");
  stopAgain();
});

test("a photo tried again after the signal went is the same upload, until its message is sent", () => {
  const photo = { uri: "file:///photo.jpg" };
  const first = uploadIdOf("o1/c1/", photo);
  expect(uploadIdOf("o1/c1/", photo)).toBe(first);
  // Sent to another conversation, it is another file there.
  expect(uploadIdOf("o1/c2/", photo)).not.toBe(first);
  uploaded("o1/c1/", [photo]);
  expect(uploadIdOf("o1/c1/", photo)).not.toBe(first);
});
