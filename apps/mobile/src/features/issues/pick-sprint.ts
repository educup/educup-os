import type { IssueSprintRef } from "@agenteschat/client";
import { type SprintMark, sprintDates } from "@agenteschat/client/lib/sprints";
import type { TFunction } from "i18next";
import { pickOne } from "../shared/PickerSheet";

/** Which sprint a task goes in: its id, null for none, undefined when the person left without choosing. */
export async function pickSprintOf(
  t: TFunction,
  locale: string,
  sprints: readonly IssueSprintRef[],
  marks: ReadonlyMap<string, SprintMark> | null,
  value: string | null,
) {
  const picked = await pickOne({
    title: t("issues.sprints.label"),
    value: value ?? "none",
    options: [
      ...sprints.map((s) => {
        const mark = marks?.get(s.id);
        return {
          key: s.id,
          label: s.name,
          sub: [mark && t(`issues.sprints.${mark}`), sprintDates(s, locale)].filter(Boolean).join(" · "),
        };
      }),
      { key: "none", label: t("issues.sprints.none") },
    ],
  });
  return picked ? (picked === "none" ? null : picked) : undefined;
}
