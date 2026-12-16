import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { useApi } from "../api/context";
import type { Summary } from "../api/support-inbox";

export function useSupportInbox(orgId: string, connectionId: string, userId: string) {
  const api = useApi().supportInbox?.(orgId, connectionId);
  const query = useInfiniteQuery({
    queryKey: ["support-inbox", orgId, connectionId, userId],
    enabled: !!userId,
    gcTime: 0,
    retry: false,
    initialPageParam: undefined as Summary | undefined,
    queryFn: ({ pageParam, signal }) => api?.list(signal, pageParam) ?? Promise.reject<never>(new Error("Unavailable")),
    getNextPageParam: (page) => (page.conversations.length === 50 ? page.conversations.at(-1) : undefined),
  });
  const receipt = useMutation({
    mutationFn: (row: Summary) => api?.read(row) ?? Promise.reject<never>(new Error("Unavailable")),
    onSuccess: async () => {
      await query.refetch();
    },
  });
  const rows = new Map<string, Summary>();
  if (!query.isError)
    for (const page of query.data?.pages ?? [])
      for (const row of page.conversations) if (!rows.has(row.externalId)) rows.set(row.externalId, row);
  return { query, receipt, rows: [...rows.values()] };
}

export function supportState(state: string) {
  switch (state) {
    case "closed":
      return "threads.status.closed";
    case "open":
      return "threads.status.open";
    case "snoozed":
      return "supportInbox.snoozed";
    case "pending":
      return "supportInbox.pending";
    default:
      return "toolReview.otherSubject";
  }
}
