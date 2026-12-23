import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Counts SQL statements per unit of work (a run, a request) without touching
 * call sites: Drizzle's logger increments the counter of the current async
 * context. Used for per-run breakdowns and for tests that bound round trips.
 */
export interface QueryTrace {
  count: number;
}

export const queryTrace = new AsyncLocalStorage<QueryTrace>();

/** Statements run by this process since start (tests compare before/after). */
export const queryTotals = { count: 0 };

export const tracingLogger = {
  logQuery() {
    queryTotals.count++;
    const store = queryTrace.getStore();
    if (store) store.count++;
  },
};

/** Runs `fn` with a fresh counter; returns its result and how many statements it ran. */
export async function countQueries<T>(fn: () => Promise<T>): Promise<{ result: T; queries: number }> {
  const store: QueryTrace = { count: 0 };
  const result = await queryTrace.run(store, fn);
  return { result, queries: store.count };
}

/** Current count in this async context (0 outside a traced unit). */
export const currentQueryCount = () => queryTrace.getStore()?.count ?? 0;

const transactionScope = new AsyncLocalStorage<{ open: boolean }>();

/**
 * Whether this code runs inside a transaction's callback, on a database `trackTransactions` marked. Work the callback
 * started and didn't wait for is outside it again once the transaction has ended.
 */
export const inTransaction = () => transactionScope.getStore()?.open === true;

/**
 * `work` as a caller of its own, in no transaction: for what starts inside one and must not be waited for there (a test
 * whose fake server is somebody else, acting meanwhile).
 */
export const outsideTransaction = <T>(work: () => T): T => transactionScope.run({ open: false }, work);

/**
 * Marks each transaction of `db` for `inTransaction` (its savepoints run inside it). A transaction holds a connection,
 * and the built-in database has only one: code inside it must never wait for work outside it that needs another.
 */
export function trackTransactions<D extends object>(db: D): D {
  const target = db as unknown as { transaction: (run: (tx: unknown) => unknown, config?: unknown) => unknown };
  const begin = target.transaction.bind(db);
  target.transaction = async (run, config) => {
    const scope = { open: true };
    try {
      return await begin((tx) => transactionScope.run(scope, () => run(tx)), config);
    } finally {
      scope.open = false;
    }
  };
  return db;
}
