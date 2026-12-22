import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { snapshotStore, warmBrowserChats, warmChat } from "@/lib/snapshot-store";
import { conversationOfPath, openingPath } from "@/lib/start";
import { STORAGE_KEYS, storage } from "@/lib/storage";
import { fakeIndexedDb } from "./fakes/indexed-db";

const disk = fakeIndexedDb();
const chat = (orgId: string, channelId: string) => snapshotStore.chats?.readNow(`${orgId}/${channelId}`) ?? null;

beforeEach(() => disk.install());
afterEach(async () => {
  await snapshotStore.remove();
  disk.uninstall();
  localStorage.clear();
});

describe("the saved conversation the page opens on", () => {
  test("is in memory once warmed, and only that one", async () => {
    disk.seed("chats", { "o1/c1": "one", "o1/c2": "two" });
    expect(chat("o1", "c1")).toBeNull();
    await warmChat("o1", "c1");
    expect(chat("o1", "c1")).toBe("one");
    expect(chat("o1", "c2")).toBeNull();
    await warmBrowserChats();
    expect(chat("o1", "c2")).toBe("two");
  });

  test("what the app wrote meanwhile wins over the disk's", async () => {
    disk.seed("chats", { "o1/c1": "old" });
    const warming = warmChat("o1", "c1");
    void snapshotStore.chats?.write("o1/c1", "new");
    await warming;
    expect(chat("o1", "c1")).toBe("new");
  });

  test("signing out while it is being read leaves nothing of that person, in memory or on disk", async () => {
    disk.seed("chats", { "o1/c1": "one", "o1/c2": "two" });
    disk.seed("snapshot", { chats: "shell" });
    const warming = [warmChat("o1", "c1"), warmBrowserChats()];
    await snapshotStore.remove();
    await Promise.all(warming);
    expect(chat("o1", "c1")).toBeNull();
    expect(chat("o1", "c2")).toBeNull();
    expect(disk.keys("chats")).toEqual([]);
    expect(disk.keys("snapshot")).toEqual([]);
  });
});

describe("the conversation an address opens on", () => {
  test("a channel by its id, a DM by who it is with, any other page none", () => {
    expect(conversationOfPath("/org/o1/c/c1")).toEqual({ orgId: "o1", channelId: "c1" });
    expect(conversationOfPath("/org/o1/dm/agent/a1")).toEqual({ orgId: "o1", dm: "agent", id: "a1" });
    expect(conversationOfPath("/org/o1/dm/person/u1")).toEqual({ orgId: "o1", dm: "person", id: "u1" });
    for (const path of ["/", "/login", "/org/o1/home", "/org/o1/c/", "/org/o1/dm/agent"])
      expect(conversationOfPath(path)).toBeNull();
  });

  test("the app's own address is the last page of the last workspace, any other is itself", () => {
    expect(openingPath("/")).toBe("/");
    storage.set(STORAGE_KEYS.lastOrg, "o1");
    expect(openingPath("/")).toBe("/");
    storage.set(STORAGE_KEYS.lastPlace, JSON.stringify({ o1: "/org/o1/c/c1", o2: "/org/o2/c/c2" }));
    expect(openingPath("/")).toBe("/org/o1/c/c1");
    expect(openingPath("/org/o2/home")).toBe("/org/o2/home");
  });
});
