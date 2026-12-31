import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { ConsultationSelection } from "../api/client";
import { useApi } from "../api/context";
import { ApiError } from "../api/http";

type Direction = "canAsk" | "canBeAskedBy";
const pageSize = 12;

/** Both editors keep a draft tied to the revision the person actually saw. No automatic write or merge. */
export function useAgentConsultations(orgId: string, userId: string, agentId: string) {
  const api = useApi().externalAgents;
  const client = useQueryClient();
  const queryKey = ["external-consultations", orgId, userId, agentId];
  const query = useQuery({
    queryKey,
    queryFn: () => api.consultations(orgId, agentId),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const [draft, setDraft] = useState<ConsultationSelection | null>(null);
  const [direction, setDirection] = useState<Direction>("canAsk");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const initial = query.data;
  const current = draft ?? initial;
  const mutation = useMutation({
    mutationFn: (selection: ConsultationSelection) => api.setConsultations(orgId, agentId, selection),
    retry: false,
    meta: { silent: true },
    onSuccess: (updated) => {
      client.setQueryData(queryKey, updated);
      setDraft(null);
    },
  });
  const conflict =
    (mutation.error instanceof ApiError && mutation.error.status === 409) ||
    (!!draft && !!initial && draft.revision !== initial.revision);
  const filter = search.trim().toLowerCase().replace(/^@/, "");
  const matches = (initial?.peers ?? []).filter(
    (p) => !filter || p.name.toLowerCase().includes(filter) || p.handle.toLowerCase().includes(filter),
  );
  const full = (current?.[direction].length ?? 0) >= 100;
  const toggle = (id: string) => {
    if (!current || conflict || mutation.isPending) return;
    const ids = current[direction];
    if (full && !ids.includes(id)) return;
    const next = { revision: current.revision, canAsk: current.canAsk, canBeAskedBy: current.canBeAskedBy };
    next[direction] = ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id].sort();
    setDraft(next);
  };
  // The first explicit save replaces the previous channel-based rules even with no selections.
  const dirty =
    initial?.revision === null ||
    initial?.unavailable ||
    (!!draft &&
      (draft.canAsk.join() !== initial?.canAsk.join() || draft.canBeAskedBy.join() !== initial?.canBeAskedBy.join()));
  const canSave = !!initial && dirty && !conflict && !query.isError && !query.isFetching && !mutation.isPending;
  return {
    query,
    direction,
    current,
    mutation,
    conflict,
    canSave,
    search,
    toggle,
    full,
    peers: matches.slice(0, limit),
    more: matches.length > limit,
    loadMore: () => setLimit((n) => n + pageSize),
    select: (value: Direction) => {
      setDirection(value);
      setSearch("");
      setLimit(pageSize);
    },
    filter: (value: string) => {
      setSearch(value);
      setLimit(pageSize);
    },
    reload: async () => {
      const reloaded = await query.refetch();
      if (reloaded.isSuccess) {
        mutation.reset();
        setDraft(null);
      }
    },
    save: (onSuccess: () => void) => {
      if (!canSave || !current) return;
      const { revision, canAsk, canBeAskedBy } = current;
      mutation.mutate({ revision, canAsk, canBeAskedBy }, { onSuccess });
    },
  };
}
