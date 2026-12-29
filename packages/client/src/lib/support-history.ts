import { hasRight } from "@agenteschat/ui/support-access";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { OpenCase, Queue } from "./support-desk";
import type { Part } from "./support-types";
import { localZone } from "./support-words";

export type PastCase = {
  externalId: string;
  title: string;
  channel: string;
  state: string;
  updated: number;
  url: string;
};
type PastList = { items: PastCase[]; next: string | null };
type PastPage = { parts: Part[]; next: number | null };
type SidePage = { threads: { id: string; partial: boolean; parts: Part[] }[]; available: boolean; next: number | null };
type Document = { name: string; data: string; type: string; partial: boolean };
const once = { gcTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false } as const;
export const canLookBack = (queue: Queue) =>
  !!queue.account.historyDays && !queue.denied && hasRight(queue.account.policy, "olderHistory");
export function useArchive(queue: Queue) {
  const kind = queue.filters.view === "tickets" ? "ticket" : "conversation";
  const [text, edit] = useState((queue.filters.query ?? "").slice(0, 180));
  const [term, search] = useState("");
  const [item, select] = useState<PastCase>();
  const active = canLookBack(queue) && queue.enabled;
  const results = useInfiniteQuery({
    ...once,
    queryKey: [...queue.identity, "older", kind, term],
    enabled: active && term.length >= 2,
    initialPageParam: "",
    queryFn: ({ signal, pageParam }) =>
      queue.api.post<PastList>(
        "archive",
        { operation: "find", term, kind, after: pageParam || undefined },
        undefined,
        signal,
      ),
    getNextPageParam: (v) => v.next ?? undefined,
  });
  const page = useInfiniteQuery({
    ...once,
    queryKey: [...queue.identity, "older-case", item?.externalId, item?.updated],
    enabled: active && !!item,
    initialPageParam: 1,
    queryFn: ({ signal, pageParam }) =>
      queue.api.post<PastPage>(
        "archive",
        { operation: "history", externalId: item?.externalId, updated: item?.updated, page: pageParam },
        undefined,
        signal,
      ),
    getNextPageParam: (v) => v.next ?? undefined,
  });
  const request = item ? page : results;
  const run = () => {
    select(undefined);
    if (term === text.trim()) void results.refetch();
    else search(text.trim());
  };
  return {
    text,
    edit,
    term,
    run,
    item,
    select,
    rows: active && !results.isError ? (results.data?.pages.flatMap((p) => p.items) ?? []) : [],
    parts: active && !page.isError ? (page.data?.pages.flatMap((p) => p.parts) ?? []) : [],
    loading: request.isFetching,
    error: request.error,
    more: request.hasNextPage ? () => void request.fetchNextPage() : undefined,
  };
}
export function canReadSide(item: OpenCase) {
  return item.details?.kind === "conversation" && item.permitted("chat") && item.permitted("note");
}
export function useSideThreads(item: OpenCase, show: boolean) {
  const active = show && item.queue.enabled && !item.queue.denied && canReadSide(item);
  const q = useInfiniteQuery({
    ...once,
    queryKey: [...item.queue.identity, item.query, "side-threads"],
    enabled: active,
    initialPageParam: 1,
    queryFn: ({ signal, pageParam }) =>
      item.api.get<SidePage>("side-threads", { ...item.query, page: pageParam }, signal),
    getNextPageParam: (v) => v.next ?? undefined,
  });
  return {
    loading: q.isFetching,
    error: q.error,
    unavailable: q.data?.pages.some((p) => !p.available),
    threads: active && !q.isError ? (q.data?.pages.flatMap((p) => p.threads) ?? []) : [],
    more: q.hasNextPage ? () => void q.fetchNextPage() : undefined,
  };
}
export const canExport = (item: OpenCase) =>
  !item.queue.denied &&
  !!item.details &&
  (!item.details.ticket || item.details.ticket.category === "Customer") &&
  hasRight(item.queue.account.policy, "downloadCases");
export function useExportZone(item: OpenCase) {
  const [zone, select] = useState(localZone || "UTC");
  const office = item.queue.account.service?.hours?.zone;
  const zones = [...new Set([localZone || "UTC", ...(office ? [office] : []), "UTC"])];
  return { zone: zones.includes(zone) ? zone : (zones[0] ?? "UTC"), zones, select };
}
export async function historyFile(item: OpenCase, format: "pdf" | "text", lang: string, zone: string) {
  const language = lang.split("-")[0];
  const locale = language === "pt" || language === "es" ? language : "en";
  const result = await item.api.post<Document>("export", { format, locale, zone }, item.query);
  const bytes = Uint8Array.from(atob(result.data), (ch) => ch.charCodeAt(0));
  return { bytes, name: result.name, type: result.type, partial: result.partial };
}
