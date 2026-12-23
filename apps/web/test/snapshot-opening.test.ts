import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { snapshotStore } from "@/lib/snapshot-store";

/** The little of IndexedDB the store uses: each answer comes later, and what was done to each transaction is told. */
function fakeDisk() {
  const stores = new Map([
    ["snapshot", new Map<string, unknown>()],
    ["chats", new Map<string, unknown>()],
  ]);
  const done: string[] = [];
  const later = <T>(result: () => T) => {
    const req: { result?: T; onsuccess?: () => void } = {};
    setTimeout(() => {
      req.result = result();
      req.onsuccess?.();
    }, 0);
    return req;
  };
  const db = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    transaction: (_name: string, mode: string) => ({
      objectStore: (name: string) => {
        const store = stores.get(name) as Map<string, unknown>;
        return {
          get: (key: string) => {
            done.push(`get ${name}`);
            return later(() => store.get(key));
          },
          put: (value: unknown, key: string) => {
            done.push(`put ${name}`);
            return later(() => void store.set(key, value));
          },
          delete: (key: string) => later(() => void store.delete(key)),
          clear: () => later(() => store.clear()),
          openCursor: () => {
            const entries = [...store];
            const req: { result?: unknown; onsuccess?: () => void } = {};
            const step = () => {
              const [entry] = entries.splice(0, 1);
              req.result = entry ? { key: entry[0], value: entry[1], continue: () => void setTimeout(step, 0) } : null;
              req.onsuccess?.();
            };
            setTimeout(step, 0);
            return req;
          },
        };
      },
      commit: () => void done.push(`commit ${mode}`),
    }),
  };
  return { done, stores, indexedDB: { open: () => later(() => db) } };
}

// The store opens the database once for the whole file.
const disk = fakeDisk();
const real = globalThis.indexedDB;
beforeEach(() => {
  Object.assign(globalThis, { indexedDB: disk.indexedDB });
  disk.done.length = 0;
});
afterEach(async () => {
  await snapshotStore.remove();
  Object.assign(globalThis, { indexedDB: real });
});

describe("the lists saved on this device, as a page opens and closes", () => {
  test("a write is closed at once: a page on its way out isn't there for the answer", () => {
    return snapshotStore.write("lists").then(() => {
      expect(disk.done).toEqual(["put snapshot", "commit readwrite"]);
    });
  });

  test("signed out while the other chats are being read: none of them comes back", async () => {
    const kept = (chat: string) => snapshotStore.chats?.readNow(chat) ?? null;
    const fill = () => {
      disk.stores.get("snapshot")?.set("chats", "lists");
      for (const id of ["c1", "c2", "c3"]) disk.stores.get("chats")?.set(`o1/${id}`, id);
    };
    const soon = () => new Promise((done) => setTimeout(done, 30));
    fill();
    await snapshotStore.read();
    await soon();
    expect(kept("o1/c3")).toBe("c3");
    await snapshotStore.remove();
    fill();
    await snapshotStore.read();
    await snapshotStore.remove();
    await soon();
    expect(["o1/c1", "o1/c2", "o1/c3"].map(kept)).toEqual([null, null, null]);
  });

  test("the conversation the page opens is there with the lists, and any of them for a direct message", async () => {
    const kept = (chat: string) => snapshotStore.chats?.readNow(chat) ?? null;
    const opened = async (path: string) => {
      await snapshotStore.remove();
      disk.stores.get("snapshot")?.set("chats", "lists");
      for (const id of ["c1", "c2", "c3"]) disk.stores.get("chats")?.set(`o1/${id}`, id);
      window.history.replaceState(null, "", path);
      await snapshotStore.read();
      return ["o1/c1", "o1/c2", "o1/c3"].map(kept);
    };
    try {
      expect(await opened("/org/o1/c/c2")).toEqual([null, "c2", null]);
      expect(await opened("/org/o1/dm/person/u2")).toEqual(["c1", "c2", "c3"]);
      // The app's own address goes where the last visit ended.
      localStorage.setItem("agentes.lastOrg", "o1");
      localStorage.setItem("agentes.lastPlace", JSON.stringify({ o1: "/org/o1/c/c3" }));
      expect(await opened("/")).toEqual([null, null, "c3"]);
    } finally {
      localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });
});
