import { type QueryClient, type QueryKey, useQueryClient } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";

const never = () => () => {};

/** Whether the query under exactly `key` is being read. `qc.isFetching` hashes the key of every query kept to find it. */
export const isFetchingKey = (qc: QueryClient, key: QueryKey) => qc.getQueryState(key)?.fetchStatus === "fetching";

/**
 * Whether the query under `key` is being read now, heard only while `watching`. A query's own `isFetching`, read once,
 * is watched for as long as its reader stays: a conversation that waited for it as it opened then drew twice at every
 * later reading of its lists, the same rows or not.
 */
export function useFetchingWhile(key: QueryKey, watching: boolean): boolean {
  const qc = useQueryClient();
  const now = () => watching && isFetchingKey(qc, key);
  const subscribe = useCallback((heard: () => void) => qc.getQueryCache().subscribe(heard), [qc]);
  return useSyncExternalStore(watching ? subscribe : never, now, now);
}
