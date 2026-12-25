import type { SnapshotStorage } from "@agenteschat/client";
import { desktopCache, hasDesktopCache } from "./desktop";
import { lastPlace } from "./start";
import { STORAGE_KEYS, storage } from "./storage";

const DB = "agentes";
const DB_VERSION = 2;
const STORE = "snapshot";
const CHATS_STORE = "chats";
const KEY = "chats";

/** In-memory mirror of tier-2 chat snapshots so `chats.readNow` answers synchronously on desktop and web. */
const chatMemory = new Map<string, string>();
let shellMemory: string | null = null;
let seededFromDesktop = false;
// Counts the clears: what was still being read from the disk while one ran belongs to whoever left, and is let go.
let generation = 0;

function seedDesktopMemory() {
  if (seededFromDesktop) return;
  seededFromDesktop = true;
  const preloaded = desktopCache.takePreload();
  if (!preloaded) return;
  for (const [k, v] of Object.entries(preloaded)) {
    if (typeof v !== "string") continue;
    if (k === "shell") shellMemory = v;
    else if (k.startsWith("chat:")) chatMemory.set(k.slice(5), v);
  }
}

/** One IndexedDB connection, opened on first use (null where IndexedDB is blocked: private mode, old browsers). */
let db: Promise<IDBDatabase | null> | null = null;
function open(): Promise<IDBDatabase | null> {
  db ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, DB_VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE);
        if (!d.objectStoreNames.contains(CHATS_STORE)) d.createObjectStore(CHATS_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return db;
}

async function run<T>(
  storeName: string,
  mode: IDBTransactionMode,
  op: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | null> {
  const conn = await open();
  if (!conn) return null;
  return new Promise((resolve) => {
    try {
      const tx = conn.transaction(storeName, mode);
      const req = op(tx.objectStore(storeName));
      // Closed now rather than once the write answers: a page on its way out isn't there for the answer.
      if (mode === "readwrite") tx.commit?.();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** The page the app is about to show: its address's, or where the last visit ended when the address names none. */
function openingPath(): string {
  const { pathname } = window.location;
  const org =
    /^\/org\/([\w-]+)\/?$/.exec(pathname)?.[1] ?? (pathname === "/" ? storage.get(STORAGE_KEYS.lastOrg) : null);
  return (org && lastPlace(org)) || pathname;
}

/** Loads persisted browser IndexedDB tier-2 chats into `chatMemory` in the background so switches hydrate synchronously. */
async function warmBrowserChats() {
  const at = generation;
  const conn = await open();
  if (at !== generation || !conn?.objectStoreNames.contains(CHATS_STORE)) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = conn.transaction(CHATS_STORE, "readonly");
      const store = tx.objectStore(CHATS_STORE);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor || at !== generation) return resolve();
        if (typeof cursor.key === "string" && typeof cursor.value === "string" && !chatMemory.has(cursor.key)) {
          chatMemory.set(cursor.key, cursor.value);
        }
        cursor.continue();
      };
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * The conversations snapshot (`createSnapshot`):
 * - Inside the Tauri desktop app: synchronous in-RAM mirror pre-populated from Rust before line 1 of JS runs,
 *   persisted asynchronously on Rust's background disk writer (zero WKWebView IndexedDB stalls).
 * - Outside the desktop app: IndexedDB with a tier-2 per-chat store warmed into RAM on boot.
 */
export const snapshotStore: SnapshotStorage = {
  readNow: () => {
    seedDesktopMemory();
    return shellMemory;
  },
  read: async () => {
    seedDesktopMemory();
    if (shellMemory !== null) return shellMemory;
    const at = generation;
    if (hasDesktopCache()) {
      const native = await desktopCache.get("shell");
      if (at !== generation) return null;
      if (shellMemory !== null) return shellMemory;
      if (native !== null) shellMemory = native;
      return native;
    }
    // The conversation being opened comes with the lists: it is drawn with them, and asks for its saved messages once.
    // The rest follow (`warmBrowserChats`): in time for a click, too late for the first screen.
    const path = openingPath();
    const chat = /^\/org\/([\w-]+)\/c\/([\w-]+)/.exec(path)?.slice(1, 3).join("/");
    const [value, saved] = await Promise.all([
      run<unknown>(STORE, "readonly", (s) => s.get(KEY)),
      chat ? run<unknown>(CHATS_STORE, "readonly", (s) => s.get(chat)) : null,
    ]);
    if (at !== generation) return null;
    if (shellMemory !== null) return shellMemory;
    if (typeof value === "string") {
      shellMemory = value;
      if (chat && typeof saved === "string") chatMemory.set(chat, saved);
      const rest = warmBrowserChats();
      // A direct message's address names who it is with, not its conversation: any of them may be the one.
      if (/^\/org\/[\w-]+\/dm\//.test(path)) await rest;
      return value;
    }
    return null;
  },
  write: async (value) => {
    seedDesktopMemory();
    shellMemory = value;
    if (hasDesktopCache()) {
      await desktopCache.set("shell", value);
      return;
    }
    await run(STORE, "readwrite", (s) => s.put(value, KEY));
  },
  remove: async () => {
    generation++;
    // A device account switch clears before the very first read. Do not seed the previous account later.
    seededFromDesktop = true;
    desktopCache.takePreload();
    shellMemory = null;
    chatMemory.clear();
    if (hasDesktopCache()) {
      await desktopCache.clear();
      return;
    }
    await Promise.all([run(STORE, "readwrite", (s) => s.delete(KEY)), run(CHATS_STORE, "readwrite", (s) => s.clear())]);
  },
  chats: {
    readNow: (chat) => {
      seedDesktopMemory();
      return chatMemory.get(chat) ?? null;
    },
    read: async (chat) => {
      const at = generation;
      const raw = hasDesktopCache()
        ? await desktopCache.get(`chat:${chat}`)
        : await run<unknown>(CHATS_STORE, "readonly", (s) => s.get(chat));
      return at === generation && typeof raw === "string" ? raw : null;
    },
    write: async (chat, value) => {
      seedDesktopMemory();
      chatMemory.set(chat, value);
      if (hasDesktopCache()) {
        await desktopCache.set(`chat:${chat}`, value);
        return;
      }
      await run(CHATS_STORE, "readwrite", (s) => s.put(value, chat));
    },
    remove: async (chat) => {
      seedDesktopMemory();
      chatMemory.delete(chat);
      if (hasDesktopCache()) {
        await desktopCache.remove(`chat:${chat}`);
        return;
      }
      await run(CHATS_STORE, "readwrite", (s) => s.delete(chat));
    },
  },
};

type Hydrator = (orgId: string, channelId: string) => boolean;
let activeHydrator: Hydrator | null = null;

/** Registers the running snapshot's tier-2 `hydrateChat` so route loaders and prefetches hydrate chats synchronously. */
export function registerChatHydrator(hydrate: Hydrator) {
  activeHydrator = hydrate;
}

/** Hydrate a warm conversation now, or start a cold read without holding up navigation. */
export function hydrateSavedChat(orgId: string, channelId: string): boolean {
  return activeHydrator?.(orgId, channelId) ?? false;
}
