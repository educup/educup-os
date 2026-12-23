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
          openCursor: () => later(() => null),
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
});
