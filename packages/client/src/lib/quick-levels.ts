import { useMutation, useMutationState, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../api/context";
import { keys } from "../api/keys";
import { refreshConnectionUsers } from "../api/queries";
import type { AgentAccess } from "../api/types";
import { type AccessBefore, type Level, saveLevelsUndoable, undoLevels } from "./access-levels";

/**
 * Levels saved at once, outside a page's save bar (the web overview's apps and built-in tools, Settings › Agents and
 * access, the phone profile's rows): `set` saves the changes and resolves to what its "Undo" needs, which `undo` puts
 * back (the toast's "Undo"), tools picked one by one included. Both show the saved tree at once and read again who
 * uses each connection. One agent's saves go one after another, each over the grants the last one left, so a level
 * picked while another saves is never lost: `asked` holds every level still on its way.
 */
export function useQuickLevels(orgId: string, agentId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const mutationKey = ["agent-levels", orgId, agentId];
  const scope = { id: mutationKey.join(":") };
  const shown = (saved: AgentAccess) => {
    qc.setQueryData(keys.agentAccess(orgId, agentId), saved);
    void qc.invalidateQueries({ queryKey: keys.scopes(orgId, agentId) });
    refreshConnectionUsers(qc, orgId);
  };
  const set = useMutation({
    mutationKey,
    scope,
    mutationFn: (changes: Record<string, Level>) => saveLevelsUndoable(api, orgId, agentId, changes),
    onSuccess: ({ saved }) => shown(saved),
  });
  const undo = useMutation({
    scope,
    mutationFn: (before: AccessBefore) => undoLevels(api, orgId, agentId, before),
    onSuccess: shown,
  });
  const asked = useMutationState({
    filters: { mutationKey, status: "pending" },
    select: (m) => m.state.variables as Record<string, Level>,
  });
  return {
    set,
    undo,
    asked: Object.assign({}, ...asked) as Record<string, Level>,
    busy: set.isPending || undo.isPending,
  };
}
