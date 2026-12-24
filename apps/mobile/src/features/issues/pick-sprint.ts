import type { IssueSprintRef } from "@agenteschat/client";
import { type SprintMark, sprintDates } from "@agenteschat/client/lib/sprints";
import type { TFunction } from "i18next";
import { pickOne } from "../shared/PickerSheet";

/** Sprints of one project, under its name when the picker shows several projects' (`section`). */
export interface SprintGroup {
  sprints: readonly IssueSprintRef[];
  section?: string;
}

/**
 * Which sprint a task goes in: its id, null for none, undefined when the person left without choosing. Several tasks
 * may be of several projects, a group each; `value` left out: they differ, none checked.
 */
export async function pickSprintOf(
  t: TFunction,
  locale: string,
  groups: readonly SprintGroup[],
  marks: ReadonlyMap<string, SprintMark> | null,
  value: string | null | undefined,
) {
  const picked = await pickOne({
    title: t("issues.sprints.label"),
    value: value === null ? "none" : value,
    options: [
      // First where sections head the others, or it would read as the last project's.
      ...(groups.length > 1 ? [{ key: "none", label: t("issues.sprints.none") }] : []),
      ...groups.flatMap(({ sprints, section }) =>
        sprints.map((s) => {
          const mark = marks?.get(s.id);
          return {
            key: s.id,
            label: s.name,
            sub: [mark && t(`issues.sprints.${mark}`), sprintDates(s, locale)].filter(Boolean).join(" · "),
            section,
          };
        }),
      ),
      ...(groups.length > 1 ? [] : [{ key: "none", label: t("issues.sprints.none") }]),
    ],
  });
  return picked ? (picked === "none" ? null : picked) : undefined;
}
