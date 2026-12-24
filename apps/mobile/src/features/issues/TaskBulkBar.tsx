import { type Issue, type ProjectSprints, useIssueAction, useIssueColumns, useIssueSprints } from "@agenteschat/client";
import {
  assigneeCounts,
  type BulkChange,
  type BulkResult,
  bulkIssues,
  bulkOutcome,
  bulkPriorities,
  bulkSprints,
  commonOf,
  labelCounts,
  runBulk,
} from "@agenteschat/client/lib/bulk-issues";
import { errorText } from "@agenteschat/client/lib/errors";
import { ownPriority } from "@agenteschat/client/lib/issue-fields";
import { PRIORITIES } from "@agenteschat/client/lib/issues";
import { pickableSprints, sprintMarks } from "@agenteschat/client/lib/sprints";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button, Locked, SCREEN_X, SideScroll, useToast } from "@/ui";
import { chooseAction, confirmAction } from "../settings/parts";
import { useColors, useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { type PickOption, pickOne } from "../shared/PickerSheet";
import { BottomBar, errorHaptic, successHaptic } from "../shared/parts";
import type { WhoRow } from "./assignable";
import { columnOfIssue } from "./logic";
import { fieldOptions, pickFieldOf } from "./pick-fields";
import { pickSprintOf } from "./pick-sprint";
import {
  chooseDue,
  chooseLevel,
  chooseStage,
  pushTaskPick,
  useDeleteTask,
  useWhoOffered,
  whoRowLabel,
} from "./pickers";

const NO_PLANS: ProjectSprints[] = [];

/**
 * Runs one change on every picked task, a few saves at a time, and says how it went. `keep`: the ones that failed,
 * which stay picked to try again; not called when all went well.
 */
export function useTaskBulk(keep: (ids: string[]) => void) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const plans = useIssueSprints(orgId).data ?? NO_PLANS;
  const action = useIssueAction(orgId);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const failed = (r: Pick<BulkResult<Issue>, "failed">, title: string) => {
    errorHaptic();
    keep(r.failed.map((f) => f.item.id));
    toast({ title, subtitle: errorText(t, r.failed[0]?.error), icon: "x" });
  };
  const change = async (tasks: readonly Issue[], what: BulkChange) => {
    setBusy(true);
    const r = await bulkIssues(tasks, what, plans, (i, patch) =>
      action.mutateAsync({ type: "update", id: i.id, patch }),
    );
    setBusy(false);
    const said = bulkOutcome(r);
    if (said.kind === "failed") return failed(r, t("mobile.issues.bulk.failed", { count: said.count }));
    successHaptic();
    toast({
      title:
        said.kind === "partly"
          ? t("mobile.issues.bulk.partly", { count: said.count, total: said.total })
          : said.kind === "changed"
            ? t("mobile.issues.bulk.changed", { count: said.count })
            : t("mobile.issues.bulk.nothing"),
    });
  };
  const remove = async (tasks: readonly Issue[], done: () => void) => {
    setBusy(true);
    const r = await runBulk(tasks, (i) => action.mutateAsync({ type: "delete", id: i.id }));
    setBusy(false);
    if (r.failed.length > 0) return failed(r, t("mobile.issues.bulk.deleteFailed", { count: r.failed.length }));
    successHaptic();
    toast({ title: t("mobile.issues.bulk.deleted", { count: r.sent.length }) });
    done();
  };
  return { plans, busy, change, remove };
}

/**
 * What changes the picked tasks together, at the screen's foot: a strip of the fields that scrolls sideways on a small
 * phone, each opening the picker the open task has. People and labels are added or taken off, never set for everyone.
 */
export function TaskBulkBar({
  tasks,
  bulk,
  onDeleted,
}: {
  tasks: Issue[];
  bulk: ReturnType<typeof useTaskBulk>;
  onDeleted: () => void;
}) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const dir = useDirectory();
  const meId = useMeId();
  const board = useIssueColumns(useOrgId()).data ?? [];
  const mayDelete = useDeleteTask().may;
  const offered = useWhoOffered();
  const { plans } = bulk;
  const run = useCallback((what: BulkChange) => void bulk.change(tasks, what), [bulk, tasks]);

  const sprints = bulkSprints(tasks, plans);
  const people = assigneeCounts(tasks);
  const labels = labelCounts(tasks);
  const project = commonOf(tasks, (i) => i.project?.id ?? null);

  const pickColumn = () =>
    board.length > 0
      ? pushTaskPick({
          what: "column",
          value: commonOf(tasks, (i) => columnOfIssue(i, board)?.id ?? null) ?? null,
          apply: (column) => run({ type: "column", column }),
        })
      : chooseStage(
          t,
          commonOf(tasks, (i) => i.status),
          (status) => run({ type: "status", status }),
        );

  const pickWho = async (add: boolean) => {
    // To add, who the open task's picker offers, as someone who sees any of these; to take off, who has any of them.
    const had = people.map((p) => p.who);
    const rows = add
      ? offered.rows(
          had,
          tasks.map((i) => i.audience),
        )
      : null;
    const option = (row: Pick<WhoRow, "who" | "name" | "sub">, section?: string, count?: number): PickOption => ({
      key: `${row.who.type}:${row.who.id}`,
      label: whoRowLabel(t, row, meId),
      sub: row.sub,
      // Mine reads "You": found by my name too.
      keywords: row.name,
      leading:
        row.who.type === "agent" ? { kind: "agent", agentId: row.who.id } : { kind: "person", userId: row.who.id },
      section,
      value: count === undefined ? undefined : String(count),
    });
    const picked = await pickOne({
      title: t(add ? "mobile.issues.bulk.addWho" : "mobile.issues.bulk.takeOffWho"),
      options: rows
        ? [
            ...rows.people.map((r) => option(r, t("channelMembers.people"))),
            ...rows.agents.map((r) => option(r, t("channelMembers.agents"))),
          ]
        : people.map((p) => option({ who: p.who, name: dir.nameOf(p.who) }, undefined, p.count)),
    });
    const list = rows ? [...rows.people, ...rows.agents].map((r) => r.who) : had;
    const who = list.find((a) => `${a.type}:${a.id}` === picked);
    if (!who) return;
    run({
      type: "assignee",
      who,
      add,
      ...(who.type === "person" ? { may: (i: Issue) => offered.sees(who.id, i.audience) } : {}),
    });
  };
  const takeOffLabel = async () => {
    const label = await pickOne({
      title: t("mobile.issues.bulk.takeOffLabel"),
      options: labels.map((l) => ({ key: l.label, label: l.label, value: String(l.count) })),
    });
    if (label) run({ type: "label", label, add: false });
  };
  const addLabel = () =>
    pushTaskPick({
      what: "label",
      value: labels.map((l) => l.label),
      projectId: project ?? null,
      apply: (label) => run({ type: "label", label, add: true }),
    });
  /** Adding, or taking off when any of them has one to take off. */
  const addOrTakeOff = (title: string, add: string, off: string, some: boolean, go: (add: boolean) => void) =>
    some
      ? chooseAction(
          title,
          [
            { label: add, icon: "plus", onPress: () => go(true) },
            { label: off, icon: "x", onPress: () => go(false) },
          ],
          t("common.cancel"),
        )
      : go(true);

  const pickPriority = async () => {
    const { scales, levels } = bulkPriorities(tasks, plans);
    const [only] = scales;
    if (!only) {
      chooseLevel(
        t,
        commonOf(tasks, (i) => i.priority),
        (priority) => run({ type: "priority", priority }),
      );
      return;
    }
    if (!levels) {
      const option = await pickFieldOf(
        t,
        only.scale,
        commonOf(tasks, (i) => ownPriority(i)?.id ?? null),
      );
      if (option !== undefined) run({ type: "field", field: only.scale, option });
      return;
    }
    // Several scales, or tasks on none: the three every task takes, then each project's own.
    const picked = await pickOne({
      title: t("issues.form.priority"),
      options: [
        ...PRIORITIES.map((p) => ({ key: p, label: t(`issues.priority.${p}`), section: t("issues.projects.all") })),
        ...scales.flatMap((s) => fieldOptions(s.scale).map((o) => ({ ...o, section: s.project.name }))),
      ],
    });
    const priority = PRIORITIES.find((p) => p === picked);
    const scale = scales.find((s) => s.scale.options.some((o) => o.id === picked))?.scale;
    if (priority) run({ type: "priority", priority });
    else if (picked && scale) run({ type: "field", field: scale, option: picked });
  };
  const pickSprint = async () => {
    const sprintId = await pickSprintOf(
      t,
      i18n.language,
      sprints.map((s) => ({ sprints: pickableSprints(s.sprints), section: s.project.name })),
      sprintMarks(plans),
      commonOf(tasks, (i) => i.sprint?.id ?? null),
    );
    if (sprintId !== undefined) run({ type: "sprint", sprintId });
  };
  const pickProject = () =>
    pushTaskPick({
      what: "project",
      value: project === undefined ? undefined : (tasks[0]?.project ?? null),
      apply: (projectId) => run({ type: "project", projectId }),
    });
  const deletable = tasks.filter(mayDelete);
  const askDelete = () => {
    const kept = tasks.length - deletable.length;
    confirmAction({
      title: t("mobile.issues.bulk.deleteTitle", { count: deletable.length }),
      text: [
        t("mobile.issues.bulk.deleteText"),
        kept > 0 ? t("mobile.issues.bulk.kept", { count: kept }) : "",
        t("common.cantUndo"),
      ]
        .filter(Boolean)
        .join(" "),
      action: t("issues.delete.confirm"),
      cancel: t("common.cancel"),
      onConfirm: () => void bulk.remove(deletable, onDeleted),
    });
  };

  const none = tasks.length === 0;
  const button = (label: string, onPress: () => void) => (
    <Button key={label} variant="secondary" size="sm" label={label} disabled={none} onPress={onPress} />
  );
  return (
    <View style={styles.dock}>
      <BottomBar bottom={insets.bottom}>
        <Locked when={bulk.busy}>
          <SideScroll fade={c.grouped} style={styles.strip} contentContainerStyle={styles.buttons}>
            {button(t("issues.column"), pickColumn)}
            {button(t("issues.form.assignee"), () =>
              addOrTakeOff(
                t("issues.form.assignee"),
                t("mobile.issues.bulk.addWho"),
                t("mobile.issues.bulk.takeOffWho"),
                people.length > 0,
                (add) => void pickWho(add),
              ),
            )}
            {button(t("issues.form.priority"), () => void pickPriority())}
            {sprints.length > 0 ? button(t("issues.sprints.label"), () => void pickSprint()) : null}
            {button(t("issues.labels.title"), () =>
              addOrTakeOff(
                t("issues.labels.title"),
                t("mobile.issues.bulk.addLabel"),
                t("mobile.issues.bulk.takeOffLabel"),
                labels.length > 0,
                (add) => (add ? addLabel() : void takeOffLabel()),
              ),
            )}
            {button(t("issues.due"), () =>
              chooseDue(
                t,
                commonOf(tasks, (i) => i.dueDate),
                (dueDate) => run({ type: "due", dueDate }),
              ),
            )}
            {button(t("issues.projects.label"), pickProject)}
            {deletable.length > 0 ? (
              <Button variant="text" size="sm" danger label={t("issues.delete.confirm")} onPress={askDelete} />
            ) : null}
          </SideScroll>
        </Locked>
      </BottomBar>
    </View>
  );
}

const styles = StyleSheet.create({
  dock: { position: "absolute", left: 0, right: 0, bottom: 0 },
  // Edge to edge, the first button on the page's side.
  strip: { marginHorizontal: -SCREEN_X },
  buttons: { gap: 8, paddingHorizontal: SCREEN_X, alignItems: "center" },
});
