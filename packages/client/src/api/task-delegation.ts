import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  type AgentTaskDelegation,
  hasTaskAccess,
  sameTaskAccess,
  setsTaskAgents,
  setsTaskDelegation,
  sharesTasks,
  type TaskAction,
  type TaskAgentDraft,
  type TaskAgentInput,
  type TaskAgents,
  taskAgentDraft,
  toggleTaskAction,
  toggleTaskRepository,
  wholeTaskAccess,
} from "../lib/task-delegation";
import { useApi } from "./context";
import { ApiError } from "./http";
import { keys } from "./keys";
import { useMe } from "./queries";
import type { Agent } from "./types";

export type { AgentTaskDelegation, TaskAction, TaskAgent, TaskAgentInput, TaskAgents } from "../lib/task-delegation";

const statusOf = (error: unknown) => (error instanceof ApiError ? error.status : 0);
/** Refused or gone: what was read before must not stay on screen. */
const lost = (error: unknown) => statusOf(error) === 403 || statusOf(error) === 404;
/** Someone else saved first: nothing was written. */
const stale = (error: unknown) => statusOf(error) === 409;

function useViewer(orgId: string) {
  const me = useMe().data;
  return { user: me?.user.id ?? "", org: me?.organizations.find((o) => o.id === orgId) };
}

/**
 * An agent's switch to manage tasks in connected projects. Null: not for this person or this agent, or a server without
 * it. A save belongs to the agent it was made on: another one on screen meanwhile shows neither its wait nor its error.
 */
export function useTaskDelegation(orgId: string, agent: Agent | undefined) {
  const api = useApi();
  const qc = useQueryClient();
  const { user, org } = useViewer(orgId);
  const agentId = agent?.id ?? "";
  const served = !!api.agents.taskDelegation && !!api.agents.setTaskDelegation;
  const allowed = served && !!user && setsTaskDelegation(org, agent);
  const read = useQuery({
    queryKey: keys.taskDelegation(orgId, user, agentId),
    queryFn: async () => {
      const call = api.agents.taskDelegation;
      if (!call) throw new Error("not served");
      return call(orgId, agentId);
    },
    enabled: allowed,
    staleTime: 0,
    gcTime: 0,
  });
  const save = useMutation({
    retry: false,
    // Never queued: a switch flipped offline must not turn on by itself later.
    networkMode: "always",
    meta: { silent: true },
    mutationFn: async (v: { orgId: string; user: string; agentId: string } & AgentTaskDelegation) => {
      const call = api.agents.setTaskDelegation;
      if (!call) throw new Error("not served");
      return call(v.orgId, v.agentId, { enabled: v.enabled, revision: v.revision });
    },
    onSuccess: async (saved, v) => {
      const key = keys.taskDelegation(v.orgId, v.user, v.agentId);
      await qc.cancelQueries({ queryKey: key });
      qc.setQueryData(key, saved);
      // Every project's list says whether it is on.
      void qc.invalidateQueries({ queryKey: keys.taskAgentsOf(v.orgId, v.user) });
    },
    // Refused, late or unanswered: what is saved now is what the switch shows.
    onError: (_, v) => {
      void qc.invalidateQueries({ queryKey: keys.taskDelegation(v.orgId, v.user, v.agentId) });
    },
  });
  if (!allowed || (read.isError && lost(read.error))) return null;
  const mine = save.variables?.orgId === orgId && save.variables.agentId === agentId && save.variables.user === user;
  const saving = mine && save.isPending;
  const data = read.data;
  // Turning it off is always possible.
  const blocked = !data?.enabled && !!agent && !sharesTasks(agent);
  return {
    /** Undefined until it is known: never drawn as off. */
    enabled: saving ? save.variables?.enabled : data?.enabled,
    failed: read.isError && !data,
    retrying: read.isFetching,
    retry: () => void read.refetch(),
    saving,
    /** It only answers its owner: it can't be turned on until it is shared. */
    blocked,
    /** Why the last press didn't save: `stale`, someone else changed it first. */
    refused: mine && save.isError && data ? { stale: stale(save.error), error: save.error } : null,
    set: (enabled: boolean) => {
      if (!data || saving || (enabled && blocked) || enabled === data.enabled) return;
      save.mutate({ orgId, user, agentId, enabled, revision: data.revision });
    },
  };
}
export type TaskDelegationSwitch = NonNullable<ReturnType<typeof useTaskDelegation>>;

type Scope = { orgId: string; user: string; projectId: string };

/**
 * What a connected project lets each shared agent do (`state`: its `github-team` connection's, null for any other).
 * Read once `open`. One agent at a time, its choice kept apart from what is saved until Save: nothing is sent by
 * picking. A choice, a wait and a refusal belong to their workspace, person, project and agent, and never show on
 * another.
 */
export function useTaskAgents(orgId: string, projectId: string, state: string | null) {
  const api = useApi();
  const qc = useQueryClient();
  const { user, org } = useViewer(orgId);
  const scope = JSON.stringify([orgId, user, projectId]);
  const [openIn, setOpenIn] = useState("");
  const [picked, pick] = useState({ scope: "", agentId: "" });
  const [edited, edit] = useState<{ scope: string; draft: TaskAgentDraft } | null>(null);
  const open = openIn === scope;
  const served = !!api.issues.taskAgents && !!api.issues.setTaskAgent;
  const allowed = served && state !== null && !!user && setsTaskAgents(org);
  const read = useQuery({
    queryKey: keys.taskAgents(orgId, user, projectId),
    queryFn: async () => {
      const call = api.issues.taskAgents;
      if (!call) throw new Error("not served");
      return call(orgId, projectId);
    },
    enabled: allowed && open,
    // Private repositories' names: read when looked at, gone from memory with the screen.
    staleTime: 0,
    gcTime: 0,
  });
  const save = useMutation({
    retry: false,
    networkMode: "always",
    meta: { silent: true },
    mutationFn: async (v: Scope & { input: TaskAgentInput; revoke: boolean }): Promise<TaskAgents> => {
      const call = api.issues.setTaskAgent;
      if (!call) throw new Error("not served");
      return call(v.orgId, v.projectId, v.input);
    },
    onSuccess: async (saved, v) => {
      const key = keys.taskAgents(v.orgId, v.user, v.projectId);
      await qc.cancelQueries({ queryKey: key });
      qc.setQueryData(key, saved);
      forget(v);
    },
    onError: (error, v) => {
      // Over someone else's change the choice starts again from what is saved now. Any other refusal keeps it.
      if (stale(error)) forget(v);
      void qc.invalidateQueries({ queryKey: keys.taskAgents(v.orgId, v.user, v.projectId) });
    },
  });
  const forget = (v: Scope & { input: TaskAgentInput }) => {
    const at = JSON.stringify([v.orgId, v.user, v.projectId]);
    edit((now) => (now?.scope === at && now.draft.agentId === v.input.agentId ? null : now));
  };
  if (!allowed) return null;

  const data = read.isError && lost(read.error) ? undefined : read.data;
  const repositories = data?.repositories.filter((r) => r.private) ?? [];
  const agents = data?.agents ?? [];
  const agent = picked.scope === scope ? agents.find((a) => a.agentId === picked.agentId) : undefined;
  const saved = agent && taskAgentDraft(agent, repositories);
  const draft =
    edited && agent && edited.scope === scope && edited.draft.agentId === agent.agentId ? edited.draft : saved;
  const unsaved = !!draft && !!saved && !sameTaskAccess(draft, saved);
  const sent = save.variables;
  const here = sent?.orgId === orgId && sent.user === user && sent.projectId === projectId;
  const saving = here && save.isPending;
  const mine = here && !!agent && sent.input.agentId === agent.agentId;
  const paused = state !== "active";
  /** Only an agent whose own switch is on takes permissions, while the project syncs. Any can still lose them. */
  const gives = !!agent?.enabled && !paused && repositories.length > 0;
  const editable = gives && !saving;
  const change = (next: TaskAgentDraft) => {
    if (!editable) return;
    if (save.isError || save.isSuccess) save.reset();
    edit({ scope, draft: next });
  };
  const send = (input: TaskAgentInput, revoke: boolean) => save.mutate({ orgId, user, projectId, input, revoke });
  return {
    open,
    setOpen: (on: boolean) => setOpenIn(on ? scope : ""),
    ready: !!data,
    error: read.isError && !data ? read.error : null,
    retrying: read.isFetching,
    retry: () => void read.refetch(),
    agents: agents.map((a) => ({
      id: a.agentId,
      name: a.name,
      enabled: a.enabled,
      access: hasTaskAccess(a),
    })),
    repositories,
    agent: agent && { id: agent.agentId, name: agent.name, enabled: agent.enabled, access: hasTaskAccess(agent) },
    /** Another agent only once this one's choice is saved or discarded, so a choice is never lost or sent for another. */
    choose: (agentId: string) => {
      if (saving || unsaved || agentId === agent?.agentId) return;
      if (save.isError || save.isSuccess) save.reset();
      edit(null);
      pick({ scope, agentId });
    },
    chooses: !saving && !unsaved,
    /** The project's sync is stopped: permissions can only be taken away. */
    paused,
    gives,
    editable,
    hasRepository: (id: string) => !!draft?.repositoryIds.includes(id),
    hasAction: (action: TaskAction) => !!draft?.actions.includes(action),
    toggleRepository: (id: string) => draft && change(toggleTaskRepository(draft, id)),
    toggleAction: (action: TaskAction) => draft && change(toggleTaskAction(draft, action)),
    unsaved,
    incomplete: unsaved && !!draft && !wholeTaskAccess(draft),
    saves: editable && unsaved && !!draft && wholeTaskAccess(draft),
    save: () => {
      if (editable && unsaved && draft && wholeTaskAccess(draft)) send(draft, false);
    },
    discard: () => {
      if (saving) return;
      save.reset();
      edit(null);
    },
    /** Takes everything away: offered while something is saved and nothing else is being chosen. */
    revokes: !!agent && hasTaskAccess(agent) && !unsaved && !saving,
    revoke: () => {
      if (agent && hasTaskAccess(agent) && !unsaved && !saving)
        send({ agentId: agent.agentId, revision: agent.revision, repositoryIds: [], actions: [] }, true);
    },
    saving: saving && !sent?.revoke,
    revoking: saving && !!sent?.revoke,
    outcome: !mine
      ? null
      : save.isSuccess
        ? ({ kind: sent?.input.actions.length ? "saved" : "revoked" } as const)
        : save.isError
          ? stale(save.error)
            ? ({ kind: "stale" } as const)
            : ({ kind: "failed", error: save.error } as const)
          : null,
  };
}
export type TaskAgentsEditor = NonNullable<ReturnType<typeof useTaskAgents>>;
