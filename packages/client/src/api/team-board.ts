import { useCallback, useEffect, useState } from "react";
import { descriptionOptions, type MergeEditor, type Resolution } from "../lib/github-resolution";
import {
  accountName,
  giveAccount,
  matchAccount,
  peopleOf,
  placeStatus,
  type TeamBoardDraft,
  teamChoice,
  teamDraft,
  teamPeople,
  togglePerson,
  toggleRepository,
  toggleRole,
} from "../lib/team-board";
import type { ApiClient } from "./client";
import { refreshGithubCards, useGithubRead } from "./github-reader";
import type { TeamAccount, TeamBoardPlan, TeamDescription } from "./team-board-types";
import type { IssueColumn, Member, OrgRole } from "./types";

type Group = {
  key: string;
  label: string;
  section: "source" | "repos" | "access" | "mapping" | "confirm" | "manage";
  options: { label: string; checked?: boolean; pick: () => void }[];
  multi?: boolean;
  editor?: MergeEditor;
};
const statusKey = (projectId: string) => `team-board/${projectId}`;

/** The connection of a project shared as tasks: null for any other project, undefined while it is being read. */
export function useTeamBoard(api: ApiClient, orgId: string, user: string | undefined, projectId: string | undefined) {
  const call = api.issues.teamBoard;
  const read = useCallback(async () => {
    if (!call || !projectId) return null;
    try {
      return (await call(orgId, projectId, { action: "status" })).status ?? null;
    } catch {
      return null;
    }
  }, [call, orgId, projectId]);
  const { value, settled } = useGithubRead(orgId, user, call && projectId ? statusKey(projectId) : "", read);
  return value ?? (settled ? null : undefined);
}

/**
 * A new task's repository, in a project shared from GitHub (ADR 0325 §5): the project's own until another is picked. A
 * public one waits for a yes: anyone can read its issues.
 */
export function useTaskRepository(
  api: ApiClient,
  orgId: string,
  user: string | undefined,
  projectId: string | undefined,
) {
  const board = useTeamBoard(api, orgId, user, projectId);
  const [picked, pick] = useState<string | null>(null);
  const [agreed, agree] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another project starts over
  useEffect(() => {
    pick(null);
    agree(false);
  }, [projectId]);
  const repositories = board?.repositories ?? [];
  const chosen =
    repositories.find((r) => r.id === picked) ?? repositories.find((r) => r.id === board?.defaultRepository) ?? null;
  const open = !!chosen && !chosen.private;
  return {
    /** The project is shared from GitHub: the task is its people's, never the form's audience. */
    shared: !!board,
    /** Who sees its tasks then, besides administrators. */
    audience: board?.audience ?? null,
    repositories,
    chosen,
    choose: (id: string) => {
      pick(id);
      agree(false);
    },
    /** The chosen repository is public. */
    open,
    agreed,
    agree,
    /** False while the project is being read, or a public repository waits for a yes. */
    ready: board !== undefined && (!open || agreed),
    /** What creating the task sends. */
    input: chosen ? { githubRepository: { id: chosen.id, ...(open ? { confirmPublic: agreed } : {}) } } : {},
  };
}

/** The steps of sharing a private project as tasks, and of the connection once it runs, as the GitHub flow draws them. */
export function useTeamBoardSteps({
  api,
  orgId,
  user,
  projectId,
  target,
  sharing,
  members,
  roles,
  columns,
  matches,
  run,
  text,
  onConnected,
}: {
  api: ApiClient;
  orgId: string;
  user: string | undefined;
  projectId: string;
  /** The private project picked, not connected yet. */
  target: { installation: string; number: number } | null;
  /** The person chose to share it as tasks. */
  sharing: boolean;
  members: Member[];
  roles: OrgRole[];
  columns: IssueColumn[];
  /** The step's filter, over its long lists. */
  matches: (name: string) => boolean;
  run: (fn: () => Promise<void>) => void;
  text: (key: string) => string;
  onConnected: () => void;
}) {
  const call = api.issues.teamBoard;
  const status = useTeamBoard(api, orgId, user, projectId);
  const [plan, setPlan] = useState<TeamBoardPlan>();
  const [draft, setDraft] = useState<TeamBoardDraft>();
  /** The matches of the connection that runs, read when they are asked for. */
  const [accounts, setAccounts] = useState<TeamAccount[]>();
  const [conflicts, show] = useState<TeamDescription[]>();
  const [choices, decide] = useState<Record<string, Resolution>>({});
  const resetReview = useCallback(() => {
    show(undefined);
    decide({});
  }, []);
  // Discard private drafts as soon as the viewer, project or connection changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new authorization boundary clears both texts
  useEffect(resetReview, [orgId, projectId, user, status?.state, resetReview]);
  const key = target && JSON.stringify(target);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another project starts over
  useEffect(() => {
    setPlan(undefined);
    setDraft(undefined);
  }, [key]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another project starts over
  useEffect(() => setAccounts(undefined), [projectId]);
  const begin = () =>
    run(async () => {
      if (!call || !target) throw Error("project.denied");
      const { plan } = await call(orgId, projectId, { action: "plan", ...target });
      if (!plan) throw Error("project.denied");
      setPlan(plan);
      setDraft(teamDraft(plan));
    });
  const changed = () => {
    for (const k of [statusKey(projectId), `indicator/${projectId}`, `board/${projectId}`])
      refreshGithubCards(orgId, k);
    onConnected();
  };
  const groups: Group[] = [];
  const add = (key: string, section: Group["section"], options: Group["options"], extra = "", multi = false) =>
    groups.push({ key, section, options, label: text(`githubApp.${key}`) + extra, multi });

  if (status) {
    const act = (action: "sync" | "pause" | "resume" | "disconnect") => () =>
      run(async () => {
        await call?.(orgId, projectId, { action });
        changed();
      });
    const match = (people?: Record<string, string>) => () =>
      run(async () => setAccounts((await call?.(orgId, projectId, { action: "people", people }))?.accounts));
    const option = (action: "sync" | "pause" | "resume" | "disconnect", label = `githubApp.cmd_${action}`) => ({
      label: text(label),
      pick: act(action),
    });
    add(
      "teamManage",
      "manage",
      [
        ...(status.state === "active" ? [option("sync"), option("pause")] : [option("resume")]),
        ...(accounts ? [] : [{ label: text("githubApp.teamAccounts"), pick: match() }]),
        ...(status.state === "active"
          ? [
              {
                label: text("githubApp.cmd_conflicts"),
                pick: () =>
                  run(async () => {
                    resetReview();
                    const res = await call?.(orgId, projectId, { action: "descriptions" });
                    show(res?.descriptions);
                  }),
              },
            ]
          : []),
        option("disconnect", "githubApp.teamDisconnect"),
      ],
      ` · ${[
        `#${status.number}`,
        text(`githubApp.state_${status.state}`),
        `${text("githubApp.teamTasks")} ${status.tasks}`,
        status.lastSuccess ? new Date(status.lastSuccess).toLocaleString() : "",
        status.failures ? text("githubApp.syncTitles.failed") : "",
      ]
        .filter(Boolean)
        .join(" · ")}`,
    );
    if (status.state === "active" && conflicts) {
      if (!conflicts.length) add("noConflicts", "manage", []);
      for (const item of conflicts) {
        const selected = choices[item.revision];
        groups.push({
          key: "conflict",
          section: "manage",
          label: "#" + item.number + " · " + text("githubApp.map_description"),
          ...descriptionOptions(item, selected, (choice) => decide({ ...choices, [item.revision]: choice }), text),
        });
        if (selected !== undefined)
          add("confirmChoices", "manage", [
            {
              label: text("githubApp.cmd_resolve"),
              pick: () =>
                run(async () => {
                  if (!call) throw Error("project.denied");
                  const description = typeof selected === "object" ? selected.merged : item[selected];
                  try {
                    await call(orgId, projectId, {
                      action: "resolveDescription",
                      taskId: item.taskId,
                      revision: item.revision,
                      description,
                    });
                  } catch (error) {
                    resetReview();
                    throw error;
                  }
                  show(conflicts.filter((c) => c.revision !== item.revision));
                  decide(Object.fromEntries(Object.entries(choices).filter(([id]) => id !== item.revision)));
                  changed();
                }),
            },
          ]);
      }
    }
    if (accounts) {
      const people = peopleOf(accounts);
      const shared = new Set(teamPeople(status.audience, members).map((m) => m.userId));
      // An administrator can have an issue without being named: only one who already does is listed.
      for (const m of members.filter((m) => shared.has(m.userId) || people[m.userId]))
        add(
          "teamAccount",
          "manage",
          [null, ...accounts].map((a) => ({
            label: a ? accountName(a) : text("githubApp.teamNoAccount"),
            checked: (people[m.userId] ?? null) === (a?.id ?? null),
            pick: match(giveAccount(people, m.userId, a?.id ?? null)),
          })),
          ` · ${m.name}`,
        );
    }
  }

  if (sharing && target && plan && draft) {
    const set = (next: TeamBoardDraft) => () => setDraft(next);
    const named = roles.filter((r) => r.kind !== "everyone");
    if (named.length)
      add(
        "teamRoles",
        "access",
        named.map((r) => ({
          label: r.name,
          checked: draft.roleIds.includes(r.id),
          pick: set(toggleRole(draft, r.id)),
        })),
        "",
        true,
      );
    add(
      "teamPeople",
      "access",
      members.map((m) => ({
        label: m.name,
        checked: draft.userIds.includes(m.userId),
        pick: set(togglePerson(draft, m.userId)),
      })),
      "",
      true,
    );
    add(
      "pickRepo",
      "repos",
      plan.repositories
        .filter((r) => matches(r.name))
        .map((r) => ({
          label: r.name + (r.private ? "" : ` · ${text("githubApp.repoPublic")}`),
          checked: draft.repositories.includes(r.id),
          pick: set(toggleRepository(draft, r.id)),
        })),
      "",
      true,
    );
    // A task that names no repository must never land in a public one.
    add(
      "teamDefault",
      "repos",
      plan.repositories
        .filter((r) => r.private && draft.repositories.includes(r.id))
        .filter((r) => matches(r.name) || r.id === draft.defaultRepository)
        .map((r) => ({
          label: r.name,
          checked: r.id === draft.defaultRepository,
          pick: set({ ...draft, defaultRepository: r.id }),
        })),
    );
    for (const s of plan.statuses)
      add(
        "map_status",
        "mapping",
        [
          ...columns.map((c) => ({
            label: c.name ?? text(`issues.status.${c.stage}`),
            checked: draft.statuses[s.id] === c.id,
            pick: set(placeStatus(draft, s.id, c.id)),
          })),
          {
            label: text("githubApp.teamNewColumn"),
            checked: draft.statuses[s.id] === null,
            pick: set(placeStatus(draft, s.id, null)),
          },
        ],
        ` · ${s.name}`,
      );
    for (const m of teamPeople(draft, members))
      add(
        "teamAccount",
        "mapping",
        plan.accounts.map((a) => ({
          label: accountName(a),
          checked: draft.people[m.userId] === a.id,
          pick: set(matchAccount(draft, m.userId, a.id)),
        })),
        ` · ${m.name}`,
      );
    const choice = teamChoice(plan, draft, members);
    if (choice)
      add(
        "teamConfirm",
        "confirm",
        [
          {
            label: text("githubApp.teamConnect"),
            pick: () =>
              run(async () => {
                await call?.(orgId, projectId, { action: "connect", ...target, ...choice, confirm: true });
                changed();
              }),
          },
        ],
        ` · ${text("githubApp.teamOpen")} ${plan.open}`,
      );
    else add("teamNeeds", "confirm", []);
  }
  return { available: !!call, status, known: status !== undefined, begin, groups };
}
