import type { Issue, ProjectField } from "@agenteschat/client";
import { byUrgency } from "@agenteschat/client/lib/issue-fields";
import { isOpen } from "@agenteschat/client/lib/issues";
import type { TFunction } from "i18next";
import { pickOne } from "../shared/PickerSheet";
import { taskTitleText } from "./logic";
import { ProjectDot } from "./parts";

const NONE = "none";

/** A field's name: the project's own scale is a task's priority, in the app's language. */
export const fieldLabel = (t: TFunction, field: Pick<ProjectField, "kind" | "name">) =>
  field.kind === "priority" ? t("issues.form.priority") : field.name;

/** An option of one of a project's fields: its id, null for none, undefined when the person left without choosing. */
export async function pickFieldOf(t: TFunction, field: ProjectField, value: string | null) {
  const name = fieldLabel(t, field);
  const picked = await pickOne({
    title: name,
    value: value ?? NONE,
    options: [
      ...(field.kind === "priority" ? byUrgency(field) : field.options).map((o) => ({
        key: o.id,
        label: o.name,
        leading: { kind: "node" as const, node: <ProjectDot color={o.color} /> },
      })),
      {
        key: NONE,
        label: t("issues.fields.none", { field: name }),
        leading: { kind: "node" as const, node: <ProjectDot /> },
      },
    ],
  });
  return picked ? (picked === NONE ? null : picked) : undefined;
}

/** The task `issue` goes under, of the ones of its project: as `pickFieldOf` answers. */
export async function pickParentOf(t: TFunction, issue: Issue, tasks: readonly Issue[]) {
  const under = new Set((issue.subIssues ?? []).map((s) => s.id));
  const picked = await pickOne({
    title: t("issues.parent.label"),
    value: issue.parentIssueId ?? NONE,
    search: true,
    options: [
      { key: NONE, label: t("issues.parent.none") },
      ...tasks
        .filter((x) => x.id !== issue.id && !under.has(x.id) && (isOpen(x) || x.id === issue.parentIssueId))
        .map((x) => ({ key: x.id, label: `#${x.number} ${taskTitleText(x.title)}` })),
    ],
  });
  return picked ? (picked === NONE ? null : picked) : undefined;
}
