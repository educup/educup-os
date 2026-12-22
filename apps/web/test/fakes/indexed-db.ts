/** The little of IndexedDB the saved snapshot uses (src/lib/snapshot-store.ts), kept in memory: each answer comes later. */
export function fakeIndexedDb() {
  const stores = new Map<string, Map<string, unknown>>([
    ["snapshot", new Map()],
    ["chats", new Map()],
  ]);
  const of = (name: string) => {
    const store = stores.get(name);
    if (!store) throw new Error(`no store ${name}`);
    return store;
  };
  const later = <T>(result: () => T) => {
    const req: { result?: T; onsuccess?: () => void; onerror?: () => void } = {};
    setTimeout(() => {
      req.result = result();
      req.onsuccess?.();
    }, 0);
    return req;
  };
  const store = (name: string) => ({
    get: (key: string) => later(() => of(name).get(key)),
    put: (value: unknown, key: string) => later(() => void of(name).set(key, value)),
    delete: (key: string) => later(() => void of(name).delete(key)),
    clear: () => later(() => of(name).clear()),
    openCursor: () => {
      const req: { result?: unknown; onsuccess?: () => void } = {};
      const entries = [...of(name)];
      const step = () => {
        const [entry] = entries.splice(0, 1);
        req.result = entry ? { key: entry[0], value: entry[1], continue: () => setTimeout(step, 0) } : null;
        req.onsuccess?.();
      };
      setTimeout(step, 0);
      return req;
    },
  });
  const db = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    transaction: () => ({ objectStore: store, commit: () => {} }),
  };
  const real = globalThis.indexedDB;
  return {
    install: () => void Object.assign(globalThis, { indexedDB: { open: () => later(() => db) } }),
    uninstall: () => void Object.assign(globalThis, { indexedDB: real }),
    seed: (name: string, values: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(values)) of(name).set(key, value);
    },
    keys: (name: string) => [...of(name).keys()],
    value: (name: string, key: string) => of(name).get(key),
  };
}
