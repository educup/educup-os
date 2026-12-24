import { type Issue, useIssueSprints, useIssues } from "@agenteschat/client";
import { dueLabel } from "@agenteschat/client/lib/format";
import { fieldKey, ownPriority } from "@agenteschat/client/lib/issue-fields";
import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { GroupedList, GroupedRow, type IconName } from "@/ui";
import { router } from "@/ui/navigation";
import { useDirectory, useOrgId } from "../shared/hooks";
import { SheetTitle } from "../shared/PromptForm";
import { useSheet } from "../shared/SheetHost";
import { type QuickField, quickFields, taskTitleText } from "./logic";
import { STAGE_ICON, useCopyTaskLink, useDeleteTask, useIssuePickers, whoText } from "./pickers";
import { TaskPickStep } from "./TaskPickScreen";
import { type FIELD_LABEL, quickLabel } from "./task-press";

const FIELD_ICON: Record<keyof typeof FIELD_LABEL, IconName> = {
  status: "circle",
  assignee: "person",
  priority: "flag",
  sprint: "calendar",
  due: "clock",
  labels: "pin",
  project: "issue",
};

/** Opens one field's picker as it mounts, with no sheet under it: what a screen reader's action asks for. */
export function TaskFieldPick({ issue, field }: { issue: Issue; field: QuickField }) {
  const { open } = useIssuePickers(issue);
  const start = useRef(() => open(field));
  useEffect(() => start.current(), []);
  return null;
}

/**
 * A held task's sheet: each of its fields with its value now, a tap opening its picker over the sheet and the pick
 * saved at once, then Abrir, Copiar link, Selecionar and, for who may, Excluir tarefa.
 */
export function TaskQuickSheet({ issue, onSelect }: { issue: Issue; onSelect: (id: string) => void }) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const sheet = useSheet();
  const dir = useDirectory();
  const plans = useIssueSprints(orgId).data;
  // The task as it is now: a pick shows on its row at once.
  const all = useIssues(orgId).data;
  const i = useMemo(() => all?.find((x) => x.id === issue.id) ?? issue, [all, issue]);
  const pickers = useIssuePickers(i, (pick) => sheet.push(<TaskPickStep pick={pick} close={sheet.back} />));
  const copy = useCopyTaskLink();
  const remove = useDeleteTask();
  const value = (key: QuickField): string => {
    switch (key) {
      case "status":
        return pickers.column ? pickers.columnLabel(pickers.column) : t(`issues.status.${i.status}`);
      case "assignee":
        return whoText(t, dir, i) ?? t("issues.noAssignee");
      case "priority":
        return ownPriority(i)?.name ?? t(`issues.priority.${i.priority}`);
      case "sprint":
        return i.sprint?.name ?? t("issues.sprints.none");
      case "due":
        return i.dueDate ? dueLabel(t, i18n.language, i.dueDate) : t("issues.noDue");
      case "labels":
        return i.labels.length > 0 ? i.labels.join(", ") : t("issues.slice.noLabel");
      case "project":
        return i.project?.name ?? t("issues.projects.none");
      default: {
        const own = i.fields?.find((f) => fieldKey(f.id) === key)?.value.name;
        return own ?? t("issues.fields.nothing");
      }
    }
  };
  return (
    <>
      <SheetTitle title={taskTitleText(i.title)} subtitle={`#${i.number}`} />
      <GroupedList>
        {quickFields(i, plans ?? []).map((f) => (
          <GroupedRow
            key={f.key}
            icon={f.key === "status" ? STAGE_ICON[i.status] : (FIELD_ICON[f.key as keyof typeof FIELD_ICON] ?? "list")}
            label={quickLabel(t, f)}
            // Under the name, whole: a column's name, seven people and a dozen labels don't fit beside it.
            sub={value(f.key)}
            subLines={0}
            menu
            onPress={() => pickers.open(f.key)}
          />
        ))}
      </GroupedList>
      <GroupedList>
        <GroupedRow
          icon="right"
          label={t("issues.conversation.open")}
          onPress={() => sheet.close(() => router.push(`/issues/${i.number}`))}
        />
        <GroupedRow icon="copy" label={t("contextMenu.copyLink")} onPress={() => sheet.close(() => copy(i))} />
        <GroupedRow
          icon="checkc"
          label={t("wiki.bulk.select")}
          onPress={() => {
            sheet.close();
            onSelect(i.id);
          }}
        />
        {remove.may(i) ? (
          <GroupedRow
            icon="trash"
            danger
            label={t("issues.delete.action")}
            onPress={() => sheet.close(() => remove.ask(i))}
          />
        ) : null}
      </GroupedList>
    </>
  );
}
