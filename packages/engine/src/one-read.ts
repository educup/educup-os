import { AsyncLocalStorage } from "node:async_hooks";
import { type Executor, inTransaction } from "@agenteschat/db";

const scope = new AsyncLocalStorage<{ over: boolean; reads: Map<string, Promise<unknown>> }>();

/**
 * Runs a read made of several (a boot, ADR 0330): what more than one of them reads through `onceInRead` is read once,
 * for all of them. It lasts as long as the read does and is no other request's, so it never holds anything back from a
 * change made before the read began. For reads alone: nothing in it may change what it then reads again.
 */
export async function oneRead<T>(read: () => Promise<T>): Promise<T> {
  // Part of a larger one: shares with all of it.
  const outer = scope.getStore();
  if (outer && !outer.over) return read();
  const mine = { over: false, reads: new Map<string, Promise<unknown>>() };
  try {
    return await scope.run(mine, read);
  } finally {
    // Work it started and didn't wait for goes on in the same context: from here on it reads for itself.
    mine.over = true;
    mine.reads.clear();
  }
}

/**
 * `load`, or what it answered already in the same `oneRead`. `key` names everything it depends on. The answer is shared:
 * whoever gets it reads it and never changes it. A transaction reads on its own.
 */
export function onceInRead<T>(db: Executor, key: string, load: () => Promise<T>): Promise<T> {
  const mine = scope.getStore();
  if (!mine || mine.over || "rollback" in db || inTransaction()) return load();
  const { reads } = mine;
  let read = reads.get(key) as Promise<T> | undefined;
  if (!read) {
    read = load();
    reads.set(key, read);
  }
  return read;
}
