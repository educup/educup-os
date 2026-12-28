import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useApi } from "../api/context";
import { newClientId } from "../api/queries";
import { errorCode } from "./errors";
import {
  type Account,
  type Accounts,
  type Action,
  type Conversation,
  type Cursor,
  defaultFilters,
  defaultLayout,
  type Filters,
  type Intent,
  type Layout,
  type Mode,
  type Page,
  type Preference,
  type Receipt,
  type Review,
  type Target,
  type Work,
} from "./support-types";

type Query = Record<string, string | number | undefined>;
type SupportRequest = ReturnType<typeof useApi>["supportDesk"];
export function deskApi(request: SupportRequest, orgId: string, connectionId: string) {
  const path = (endpoint: string) => [connectionId, ...endpoint.split("/")].filter(Boolean);
  return {
    get: <T>(p: string, query?: Query, signal?: AbortSignal) => request<T>(orgId, path(p), { query, signal }),
    post: <T>(p: string, json: unknown, query?: Query, signal?: AbortSignal) =>
      request<T>(orgId, path(p), { method: "POST", json, query, signal }),
  };
}
export type DeskApi = ReturnType<typeof deskApi>;
export const keyOf = (s: Target) => ({ externalId: s.externalId, version: s.version });
const noStore = { gcTime: 0, retry: false } as const;
const pages = (orgId: string, userId: string, connectionId?: string) => [
  "support-desk",
  orgId,
  userId,
  ...(connectionId ? [connectionId] : []),
];
export function useDesk(orgId: string, userId: string, preferred?: string) {
  const request = useApi().supportDesk;
  const qc = useQueryClient();
  const root = useMemo(() => deskApi(request, orgId, ""), [request, orgId]);
  const query = useQuery({
    ...noStore,
    queryKey: [...pages(orgId, userId), "accounts"],
    enabled: !!orgId && !!userId,
    queryFn: ({ signal }) => root.get<Accounts>("", undefined, signal),
    refetchInterval: 60000,
  });
  const list = query.isError ? undefined : query.data;
  const available = list?.items.find((a) => a.connectionId === preferred);
  const account = preferred ? available : (list?.items.find((a) => a.enabled && a.policy) ?? list?.items[0]);
  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: pages(orgId, userId) }), [orgId, userId, qc]);
  return { root, query, list, account, orgId, userId, refresh };
}
export type Desk = ReturnType<typeof useDesk>;
export function useQueue(desk: Desk, account: Account) {
  const { orgId, userId } = desk;
  const { connectionId } = account;
  const request = useApi().supportDesk;
  const api = useMemo(() => deskApi(request, orgId, connectionId), [request, orgId, connectionId]);
  const [filters, setFilters] = useState<Filters>(defaultFilters);
  const [selected, select] = useState<Target[]>([]);
  const [layout, override] = useState<Layout | null>(null);
  const identity = pages(orgId, userId, connectionId);
  const enabled = account.enabled && !!account.policy;
  const preferences = useQuery({
    ...noStore,
    enabled,
    queryKey: [...identity, "preferences"],
    queryFn: ({ signal }) => api.get<Preference[]>("preferences", undefined, signal),
  });
  const query = useInfiniteQuery({
    ...noStore,
    enabled,
    queryKey: [...identity, "queue", filters],
    refetchInterval: 45000,
    initialPageParam: undefined as Cursor | undefined,
    queryFn: ({ signal, pageParam }) => api.post<Page>("queue", { ...filters, cursor: pageParam }, undefined, signal),
    getNextPageParam: (p) => p.next ?? undefined,
  });
  const data = query.isError ? undefined : query.data;
  const rows = Array.from(new Map(data?.pages.flatMap((p) => p.items).map((r) => [r.externalId, r])).values());
  const first = data?.pages[0];
  const saved = preferences.data?.find((p) => p.kind === "preferences");
  const views = preferences.data?.filter((p) => p.kind === "view") ?? [];
  const save = async (value: unknown) => {
    await api.post("preferences", value);
    await preferences.refetch();
  };
  const update = useCallback((next: Partial<Filters>, replace = false) => {
    select([]);
    setFilters((prev) => ({ ...(replace ? defaultFilters : prev), ...next }));
  }, []);
  const changeLayout = async (value: Layout) => {
    override(value);
    try {
      await save({ kind: "preferences", data: value });
    } finally {
      override(null);
    }
  };
  const toggle = (row: Target) =>
    select((current) =>
      current.some((i) => i.externalId === row.externalId)
        ? current.filter((i) => i.externalId !== row.externalId)
        : current.length >= 50
          ? current
          : [...current, keyOf(row)],
    );
  return {
    api,
    account,
    orgId,
    userId,
    identity,
    query,
    filters,
    update,
    rows,
    counts: first?.counts,
    stale: first?.stale ?? true,
    asOf: first?.asOf,
    enabled,
    preferences,
    views,
    save,
    layout: layout ?? (saved?.kind === "preferences" ? saved.data : defaultLayout),
    changeLayout,
    selection: selected,
    toggle,
    clear: () => select([]),
    refresh: desk.refresh,
  };
}
export type Queue = ReturnType<typeof useQueue>;
export function useCase(queue: Queue, target: Target) {
  const { api, identity, enabled } = queue;
  const { externalId, version } = target;
  const query = useMemo(() => ({ externalId, version }), [externalId, version]);
  const key = [...identity, externalId, version];
  const history = useInfiniteQuery({
    ...noStore,
    enabled,
    queryKey: [...key, "timeline"],
    refetchOnWindowFocus: false,
    initialPageParam: 1,
    staleTime: 30000,
    queryFn: ({ signal, pageParam }) => api.get<Conversation>("detail", { ...query, page: pageParam }, signal),
    getNextPageParam: (p) => p.next ?? undefined,
  });
  const details = !history.isError ? history.data?.pages[0]?.details : null;
  const parts = details
    ? Array.from(new Map(history.data?.pages.flatMap((p) => p.parts).map((part) => [part.id, part])).values())
    : [];
  const work = useInfiniteQuery({
    ...noStore,
    queryKey: [...key, "work"],
    enabled: enabled && !!details,
    refetchInterval: 20000,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) => api.get<Work>("work", { ...query, before: pageParam }, signal),
    getNextPageParam: (p) => p.before ?? undefined,
  });
  const latest = work.isError ? undefined : work.data?.pages[0];
  const chat = latest
    ? Array.from(
        new Map(
          work.data?.pages
            .slice()
            .reverse()
            .flatMap((p) => p.chat)
            .map((m) => [m.id, m]),
        ).values(),
      )
    : [];
  const read = !!details;
  useEffect(() => {
    if (!read) return;
    let stopped = false;
    void api
      .post("read", {}, query)
      .then(() => {
        if (!stopped) void queue.query.refetch();
      })
      .catch(() => {});
    return () => {
      stopped = true;
    };
  }, [api, query, read, queue.query.refetch]);
  const record = useCallback(async <T>(v: unknown) => api.post<T>("work", v, query), [api, query]);
  return { api, query, history, details, parts, work, latest, chat, record, queue };
}
export type OpenCase = ReturnType<typeof useCase>;
/** Per-person, per-case queries are ephemeral. Never reuse panel data between accounts or versions. */
export function useCaseRead<T>(item: OpenCase, path: string, params: Query = {}, enabled = true) {
  const { api, query, queue } = item;
  return useQuery({
    ...noStore,
    queryKey: [...queue.identity, query.externalId, query.version, path, params],
    enabled: enabled && queue.enabled && !!item.details,
    queryFn: ({ signal }) => api.get<T>(path, { ...params, ...query }, signal),
  });
}
export type Outcome = { externalId: string; state: string; receipt?: Receipt; code?: string };
export type Batch = { reviews: { intent: Intent; review: Review }[]; errors: Outcome[] };
export async function reviewBatch(
  api: DeskApi,
  targets: Target[],
  action: Action,
  signal?: AbortSignal,
): Promise<Batch> {
  const result: Batch = { reviews: [], errors: [] };
  if (!targets.length || targets.length > 50 || new Set(targets.map((t) => t.externalId)).size !== targets.length)
    throw new Error("Invalid selection");
  for (const target of targets) {
    signal?.throwIfAborted();
    const intent: Intent = { ...keyOf(target), action, id: newClientId(), bulk: targets.length > 1 };
    try {
      const review = await api.post<Review>("review", intent, undefined, signal);
      if (review.id !== intent.id || review.externalId !== target.externalId || review.version !== target.version)
        throw new Error("Review changed");
      result.reviews.push({ intent, review });
    } catch (e) {
      signal?.throwIfAborted();
      result.errors.push({ externalId: target.externalId, state: "blocked", code: errorCode(e) ?? undefined });
    }
  }
  return result;
}
export async function executeBatch(api: DeskApi, batch: Batch, signal?: AbortSignal) {
  const results: Outcome[] = [...batch.errors];
  for (const { intent, review } of batch.reviews) {
    if (signal?.aborted) {
      results.push({ externalId: intent.externalId, state: "cancelled" });
      continue;
    }
    try {
      const receipt = await api.post<Receipt>(
        "execute",
        { confirmation: review.confirmation, request: intent },
        undefined,
        signal,
      );
      results.push({ externalId: intent.externalId, state: receipt.state, receipt });
    } catch (e) {
      // A lost HTTP response might follow a provider write. Keep the draft, never retry on reconnect.
      results.push({ externalId: intent.externalId, state: "uncertain", code: errorCode(e) ?? undefined });
    }
  }
  return results;
}

export function useReview(api: DeskApi, scope: string) {
  const [batch, show] = useState<Batch | null>(null);
  const [results, report] = useState<Outcome[]>([]);
  const [busy, wait] = useState(false);
  const running = useRef<AbortController | null>(null);
  const cancel = useCallback(() => {
    running.current?.abort();
    running.current = null;
    show(null);
    wait(false);
  }, []);
  const previousScope = useRef(scope);
  useEffect(() => {
    if (previousScope.current !== scope) {
      previousScope.current = scope;
      cancel();
      report([]);
    }
    return () => running.current?.abort();
  }, [scope, cancel]);
  const prepare = async (targets: Target[], action: Action) => {
    if (running.current) return;
    const lock = new AbortController();
    running.current = lock;
    wait(true);
    show(null);
    report([]);
    try {
      const reviewed = await reviewBatch(api, targets, action, lock.signal);
      if (!lock.signal.aborted) show(reviewed);
    } finally {
      if (running.current === lock) {
        running.current = null;
        wait(false);
      }
    }
  };
  const confirm = async () => {
    if (!batch || running.current) return;
    const lock = new AbortController();
    running.current = lock;
    wait(true);
    show(null);
    try {
      const done = await executeBatch(api, batch, lock.signal);
      if (!lock.signal.aborted) {
        report(done);
        return done;
      }
    } finally {
      if (running.current === lock) {
        running.current = null;
        wait(false);
      }
    }
  };
  return { batch, results, prepare, confirm, cancel, busy };
}
export type ReviewControl = ReturnType<typeof useReview>;
export type AuthorMode = Mode | "view";
