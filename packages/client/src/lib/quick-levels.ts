import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../api/context";
import { keys } from "../api/keys";
import { refreshConnectionUsers } from "../api/queries";
import type { AccessInput, AgentAccess } from "../api/types";
import { type Level, saveLevelsUndoable } from "./access-levels";

/**
 * Levels saved at once, outside a page's save bar (the web overview's apps and built-in tools, the phone profile's
 * rows): `set` saves the changes and resolves to the grants as they were before, which `undo` puts back (the toast's
 * "Undo"), tools picked one by one included. Both show the saved tree at once and read again who uses each connection.
 */
export function useQuickLevels(orgId: string, agentId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const shown = (saved: AgentAccess) => {
    qc.setQueryData(keys.agentAccess(orgId, agentId), saved);
    void qc.invalidateQueries({ queryKey: keys.scopes(orgId, agentId) });
    refreshConnectionUsers(qc, orgId);
  };
  const set = useMutation({
    mutationFn: (changes: Record<string, Level>) => saveLevelsUndoable(api, orgId, agentId, changes),
    onSuccess: ({ saved }) => shown(saved),
  });
  const undo = useMutation({
    mutationFn: (before: AccessInput) => api.access.set(orgId, agentId, before),
    onSuccess: shown,
  });
  return { set, undo, busy: set.isPending || undo.isPending };
}
