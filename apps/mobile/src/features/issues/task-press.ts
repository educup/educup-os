import type { Issue, ProjectSprints } from "@agenteschat/client";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { AccessibilityActionEvent, PressableProps } from "react-native";
import { router } from "@/ui/navigation";
import { type QuickField, quickFields } from "./logic";

/** What a held row or card of the list may do, the same object while nothing about it changes (the rows are memoed). */
export interface TaskActs {
  plans: readonly ProjectSprints[];
  /** Opens its quick changes. */
  hold: (issue: Issue) => void;
  /** Opens one of its fields' pickers at once (a screen reader's action). */
  change: (issue: Issue, field: QuickField) => void;
  copy: (issue: Issue) => void;
  select: (id: string) => void;
  toggle: (id: string) => void;
  mayDelete: (issue: Issue) => boolean;
  remove: (issue: Issue) => void;
}

export const FIELD_LABEL = {
  status: "issues.column",
  assignee: "issues.form.assignee",
  priority: "issues.form.priority",
  sprint: "issues.sprints.label",
  due: "issues.due",
  labels: "issues.labels.title",
  project: "issues.projects.label",
} as const;

/** A field's name as people read it: ours, or a project's own field's. */
export const quickLabel = (t: TFunction, { key, name }: { key: QuickField; name?: string }) =>
  name ?? t(FIELD_LABEL[key as keyof typeof FIELD_LABEL]);

/**
 * How a row or a card of the list answers: a tap opens the task and holding it opens its quick changes, each also an
 * action of the screen reader's. While tasks are being picked (`picked` isn't null) a tap picks it or leaves it. With
 * no `acts` (who can't change tasks) it only opens.
 */
export function useTaskPress(
  i: Issue,
  acts: TaskActs | null,
  picked: boolean | null,
): Pick<
  PressableProps,
  | "onPress"
  | "onLongPress"
  | "accessibilityRole"
  | "accessibilityState"
  | "accessibilityActions"
  | "onAccessibilityAction"
> {
  const { t } = useTranslation();
  const open = () => router.push(`/issues/${i.number}`);
  if (!acts) return { accessibilityRole: "button", onPress: open };
  if (picked !== null)
    return {
      accessibilityRole: "checkbox",
      accessibilityState: { checked: picked },
      onPress: () => acts.toggle(i.id),
    };
  const fields = quickFields(i, acts.plans);
  const more = [
    { name: "copy", label: t("contextMenu.copyLink"), run: () => acts.copy(i) },
    { name: "select", label: t("wiki.bulk.select"), run: () => acts.select(i.id) },
    ...(acts.mayDelete(i) ? [{ name: "delete", label: t("issues.delete.action"), run: () => acts.remove(i) }] : []),
  ];
  return {
    accessibilityRole: "button",
    onPress: open,
    onLongPress: () => acts.hold(i),
    accessibilityActions: [
      ...fields.map((f) => ({ name: f.key, label: quickLabel(t, f) })),
      ...more.map(({ name, label }) => ({ name, label })),
    ],
    onAccessibilityAction: ({ nativeEvent: { actionName } }: AccessibilityActionEvent) => {
      const field = fields.find((f) => f.key === actionName);
      if (field) acts.change(i, field.key);
      else more.find((a) => a.name === actionName)?.run();
    },
  };
}
