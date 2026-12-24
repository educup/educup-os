import {
  type Actor,
  type Issue,
  type IssuePriority,
  type IssueStatus,
  type Member,
  type OrgRole,
  type ProjectField,
  useIssueAction,
  useIssueColumns,
  useIssueSprints,
  useIssues,
} from "@agenteschat/client";
import { fieldKey, priorityScale, selectFields } from "@agenteschat/client/lib/issue-fields";
import { assigneeNames, canDeleteIssue, deleteIssueText, PRIORITIES, STATUSES } from "@agenteschat/client/lib/issues";
import { pickableSprints, sprintMarks } from "@agenteschat/client/lib/sprints";
import type { TFunction } from "i18next";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { serverUrl } from "@/lib/server";
import { useOrg } from "@/providers/org";
import { type IconName, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { chooseAction, confirmAction } from "../settings/parts";
import { useDirectory, useMeId, useOrgId, useOwnerRoles } from "../shared/hooks";
import { copyText } from "../shared/parts";
import { mayHaveTask, type TaskReaders, type WhoRow, whoOffered } from "./assignable";
import { columnOfIssue, DUE_CHOICES, dueDateOf, type QuickField } from "./logic";
import { useColumnLabel } from "./parts";
import { firstAgentAdded, openTaskPick, type TaskPick } from "./pick";
import { pickFieldOf, pickParentOf } from "./pick-fields";
import { pickSprintOf } from "./pick-sprint";
import { useStartAgent } from "./useStartAgent";

/** Opens a pick on its own screen. */
export function pushTaskPick(pick: TaskPick) {
  openTaskPick(pick);
  router.push("/issues/pick");
}

/** The short fixed lists, in the app's menu of choices; `value` left out: several tasks that differ, none checked. */
export const chooseStage = (t: TFunction, value: IssueStatus | undefined, apply: (status: IssueStatus) => void) =>
  chooseAction(
    t("issues.column"),
    STATUSES.map((s) => ({ label: t(`issues.status.${s}`), checked: s === value, onPress: () => apply(s) })),
    t("common.cancel"),
  );
export const chooseLevel = (t: TFunction, value: IssuePriority | undefined, apply: (level: IssuePriority) => void) =>
  chooseAction(
    t("issues.form.priority"),
    PRIORITIES.map((p) => ({ label: t(`issues.priority.${p}`), checked: p === value, onPress: () => apply(p) })),
    t("common.cancel"),
  );
export const chooseDue = (t: TFunction, value: string | null | undefined, apply: (day: string | null) => void) =>
  chooseAction(
    t("issues.due"),
    DUE_CHOICES.map((d) => ({
      label: t(`mobile.issues.form.dueChoice.${d}`),
      checked: dueDateOf(d) === value,
      onPress: () => apply(dueDateOf(d)),
    })),
    t("common.cancel"),
  );

/** The stage's mark on the strip's Coluna. */
export const STAGE_ICON: Record<IssueStatus, IconName> = {
  todo: "circle",
  in_progress: "clock",
  in_review: "code",
  done: "checkc",
  canceled: "x",
};

/** Who has a task, as a short list of names; nobody: nothing. */
export const whoText = (t: TFunction, dir: { nameOf: (who: Actor) => string }, i: Pick<Issue, "assignees">) =>
  i.assignees.length > 0
    ? assigneeNames(
        t,
        i.assignees.map((a) => dir.nameOf(a)),
      )
    : null;

/**
 * What changes a task's fields: its project, its column (or its stage while the board's columns load), who does it
 * (several, each tap saved at once; the first agent it gets is asked and starts) and who sees it on their own pushed
 * screens; its priority and its due date, short fixed lists, in the app's menu of choices. The head's strip, "…" and
 * the list's quick changes share them; `show`: where the ones with a screen open, a step of the sheet in the last.
 *
 * A save's notice comes from its promise, never from `mutate`'s callbacks, which don't run once the sheet that asked
 * for it has closed.
 */
export function useIssuePickers(i: Issue, show: (pick: TaskPick) => void = pushTaskPick) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const action = useIssueAction(orgId);
  const start = useStartAgent();
  const columns = useIssueColumns(orgId);
  const columnLabel = useColumnLabel();
  const toast = useToast();
  const failed = () => toast({ title: t("mobile.app.failed"), icon: "x" });
  const update = (patch: Parameters<typeof action.mutate>[0], done?: string) =>
    void action.mutateAsync(patch).then(() => toast({ title: done ?? t("mobile.issues.changed") }), failed);
  // One tap on the who picker, saved at once (ADR 0188). The first agent the task gets is asked and starts on it, the
  // others it has staying, as a single pick always did; with an agent on it already, another one only gets the task.
  // A save that fails says so and rejects, which takes the tap back on the picker; an agent that couldn't start stays
  // the task's (`useStartAgent` says why), so that tap stays.
  const assign = (next: Actor[], was: Actor[]) => {
    const starter = firstAgentAdded(was, next);
    if (starter) return start.run({ ...i, assignees: was }, starter.id, { done: t("mobile.issues.changed") });
    return action.mutateAsync({ type: "update", id: i.id, patch: { assignees: next } }).catch((error: unknown) => {
      failed();
      throw error;
    });
  };
  const board = columns.data ?? [];
  const column = columnOfIssue(i, board);
  const planned = useIssueSprints(orgId).data ?? [];
  const project = planned.find((p) => p.projectId === i.project?.id);
  const sprints = pickableSprints(project?.sprints ?? [], i.sprint);
  const own = project?.fields;
  const scale = priorityScale(own);
  const tasks = useIssues(orgId, "", i.project?.id ?? "none").data ?? [];
  const pickField = async (field: ProjectField) => {
    const was = i.fields?.find((f) => f.id === field.id)?.value.id ?? null;
    const next = await pickFieldOf(t, field, was);
    if (next !== undefined && next !== was)
      update({ type: "update", id: i.id, patch: { fields: { [field.id]: next } } });
  };
  const pickers = {
    /** Its project's sprints around today; none for a project without them. */
    sprints,
    pickSprint: async () => {
      const next = await pickSprintOf(t, i18n.language, [{ sprints }], sprintMarks(planned), i.sprint?.id ?? null);
      if (next !== undefined && next !== (i.sprint?.id ?? null))
        update({ type: "update", id: i.id, patch: { sprintId: next } });
    },
    column,
    columnLabel,
    // Columns not loaded (or failed): the stages, as before the board had columns.
    pickColumn: () =>
      board.length > 0
        ? show({
            what: "column",
            value: column?.id ?? null,
            apply: (c) => {
              if (c.id === column?.id) return;
              update(
                { type: "update", id: i.id, patch: { columnId: c.id } },
                t("mobile.issues.moved", { number: i.number, column: columnLabel(c) }),
              );
            },
          })
        : chooseStage(t, i.status, (status) => update({ type: "update", id: i.id, patch: { status } })),
    pickAssignee: () =>
      show({
        what: "who",
        value: i.assignees,
        ...(i.audience ? { readers: i.audience } : {}),
        apply: assign,
      }),
    pickProject: () =>
      show({
        what: "project",
        value: i.project ?? null,
        apply: (projectId) => {
          if (projectId !== (i.project?.id ?? null)) update({ type: "update", id: i.id, patch: { projectId } });
        },
      }),
    /** Its project's own fields besides its priority scale (ADR 0327). */
    fields: selectFields(own),
    pickField,
    pickLabels: () =>
      show({
        what: "labels",
        value: i.labels,
        projectId: i.project?.id ?? null,
        apply: (labels) => void action.mutateAsync({ type: "update", id: i.id, patch: { labels } }).catch(failed),
      }),
    tasks,
    pickParent: async () => {
      const next = await pickParentOf(t, i, tasks);
      if (next !== undefined && next !== (i.parentIssueId ?? null))
        update({ type: "update", id: i.id, patch: { parentIssueId: next } });
    },
    pickPriority: () =>
      scale
        ? void pickField(scale)
        : chooseLevel(t, i.priority, (priority) => update({ type: "update", id: i.id, patch: { priority } })),
    pickDue: () => chooseDue(t, i.dueDate, (dueDate) => update({ type: "update", id: i.id, patch: { dueDate } })),
    pickWhoSees: () => router.push({ pathname: "/who-sees", params: { number: i.number } }),
  };
  /** Opens one of the quick changes by its name (`quickFields`). */
  const open = (field: QuickField) => {
    if (field === "status") pickers.pickColumn();
    else if (field === "assignee") pickers.pickAssignee();
    else if (field === "priority") pickers.pickPriority();
    else if (field === "sprint") void pickers.pickSprint();
    else if (field === "due") pickers.pickDue();
    else if (field === "labels") pickers.pickLabels();
    else if (field === "project") pickers.pickProject();
    else {
      const own = pickers.fields.find((f) => fieldKey(f.id) === field);
      if (own) void pickField(own);
    }
  };
  return { ...pickers, open };
}

/** Who can be given tasks (`whoOffered`): `rows` for one's readers, `sees` whether someone sees a task. */
export function useWhoOffered() {
  const { i18n } = useTranslation();
  const dir = useDirectory();
  const meId = useMeId();
  // Until the roles load, an administrator shows only where the task names them, or as an owner.
  const roles = useOwnerRoles() ?? NO_ROLES;
  const sees = (person: Pick<Member, "userId" | "role" | "roleIds">, readers: TaskReaders | undefined) =>
    mayHaveTask(person, readers, roles);
  return {
    sees: (userId: string, readers: TaskReaders | undefined) => {
      const member = dir.memberById.get(userId);
      return member !== undefined && sees(member, readers);
    },
    /** `readers`: of one task, or of several, where someone who sees any of them is offered. */
    rows: (had: readonly Actor[], readers: readonly (TaskReaders | undefined)[], query = "") =>
      whoOffered({
        members: dir.memberById.values(),
        agents: dir.agents,
        had,
        meId,
        sees: (person) => readers.some((r) => sees(person, r)),
        nameOf: dir.nameOf,
        query,
        locale: i18n.language,
      }),
  };
}
const NO_ROLES: OrgRole[] = [];

/** How a row of `whoOffered` names them: "You" for me, and words for someone who left. */
export const whoRowLabel = (t: TFunction, { who, name }: Pick<WhoRow, "who" | "name">, meId: string | null) =>
  who.type === "person" && who.id === meId ? t("mobile.issues.you") : name || t("threads.someone");

/** Deleting a task, for who may: asked first, with what goes with it. `onDone`: once it is gone. */
export function useDeleteTask() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const meId = useMeId();
  const dir = useDirectory();
  const action = useIssueAction(useOrgId());
  const toast = useToast();
  const may = useCallback((i: Pick<Issue, "createdBy">) => canDeleteIssue(org, i, meId), [org, meId]);
  const ask = (i: Issue, onDone?: () => void) => {
    const working = i.work && i.work.state !== "stalled" ? dir.nameOf({ type: "agent", id: i.work.agentId }) : null;
    confirmAction({
      title: t("issues.delete.title", { number: i.number }),
      text: deleteIssueText(t, i, working),
      action: t("issues.delete.confirm"),
      cancel: t("common.cancel"),
      onConfirm: () =>
        void action.mutateAsync({ type: "delete", id: i.id }).then(
          () => {
            toast({ title: t("issues.delete.done", { number: i.number }) });
            onDone?.();
          },
          () => toast({ title: t("mobile.app.failed"), icon: "x" }),
        ),
    });
  };
  return { may, ask };
}

/** Copies a task's web address, which opens it here too. */
export function useCopyTaskLink() {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const toast = useToast();
  return (i: Pick<Issue, "number">) =>
    void copyText(`${serverUrl()}/org/${orgId}/issues/${i.number}`, {
      confirm: () => toast({ title: t("contextMenu.linkCopied"), icon: "copy" }),
    }).then((ok) => {
      if (!ok) toast({ title: t("mobile.app.failed"), icon: "x" });
    });
}
