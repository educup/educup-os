import { type OutboxStorage, outbox } from "@agenteschat/client";
import type { QueryClient } from "@tanstack/react-query";
import { STORAGE_KEYS, sessionStore, storage } from "./storage";

const PREFIX = `${STORAGE_KEYS.outbox}.`;
/** This page's own place among those of the browser's other tabs. */
const own = `${PREFIX}${Math.random().toString(36).slice(2)}`;

/** Lets go of the lock that says this page is open; null while it holds none. */
let release: (() => void) | null = null;

/** The browser's locks, which a page that closes (or is killed) lets go of. Missing on a plain-http address. */
const locks = () => (typeof navigator === "undefined" ? undefined : navigator.locks);

/** Holds this page's lock while something of its waits, so no other tab takes it in. */
function hold(on: boolean) {
  if (on === (release !== null)) return;
  if (!on) {
    release?.();
    release = null;
    return;
  }
  const until = Promise.withResolvers<void>();
  release = until.resolve;
  void locks()
    ?.request(own, () => until.promise)
    .catch(() => {});
}

/**
 * Where the web keeps my messages without an answer (`outbox`): in the tab's own storage, which a reload reads again
 * at once, and in the browser's, where they outlive the tab. A page that closed with something in it left it there for
 * the next one (`adoptLeftOutboxes`).
 */
export const webOutboxStore: OutboxStorage = {
  read: () => sessionStore.get(STORAGE_KEYS.outbox),
  write(value) {
    sessionStore.set(STORAGE_KEYS.outbox, value);
    const some = value !== "[]";
    if (some) storage.set(own, value);
    else storage.remove(own);
    hold(some);
  },
};

const leftHere = () => {
  try {
    return Object.keys(localStorage).filter((name) => name.startsWith(PREFIX) && name !== own);
  } catch {
    return [];
  }
};

/**
 * Takes in what pages of this browser that are gone left waiting, mine alone (`me`; another account's stays for it).
 * One still open holds its lock. Without locks an open one's may be taken too: the server writes a message sent from
 * two pages once, by its `clientId`. How many it took in.
 */
export async function adoptLeftOutboxes(qc: QueryClient, me: string): Promise<number> {
  let adopted = 0;
  for (const name of leftHere()) {
    const take = () => {
      const value = storage.get(name);
      const count = outbox.adopt(value, me);
      const mine = count > 0;
      adopted += count;
      // Somebody else's alone: kept for when they are back.
      if (mine || !holdsOthers(value, me)) storage.remove(name);
      if (mine) outbox.show(qc);
    };
    const all = locks();
    if (all) await all.request(name, { ifAvailable: true }, (lock) => void (lock && take())).catch(() => {});
    else take();
  }
  return adopted;
}

function holdsOthers(value: string | null, me: string): boolean {
  try {
    const kept = JSON.parse(value ?? "[]") as { message?: { author?: { id?: string } } }[];
    return (
      Array.isArray(kept) && kept.some((w) => typeof w?.message?.author?.id === "string" && w.message.author.id !== me)
    );
  } catch {
    return false;
  }
}

/** Signing out forgets them all in this browser, as it does the drafts. */
export function forgetLeftOutboxes() {
  for (const name of leftHere()) storage.remove(name);
}
