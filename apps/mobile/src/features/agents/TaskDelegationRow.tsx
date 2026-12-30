import { type Agent, useTaskDelegation } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { useTranslation } from "react-i18next";
import { GroupedFooter, GroupedList, GroupedRow } from "@/ui";
import { RowBones } from "../roles/parts";
import { Gap } from "../settings/parts";
import { useOrgId } from "../shared/hooks";

/**
 * The web's switch on the phone: whether a shared agent may manage tasks in connected GitHub projects (ADR 0325), off
 * until an administrator who manages agents turns it on. What it may do is each project's (`TaskAgents`). Nobody else
 * has it.
 */
export function TaskDelegationRow({ agent }: { agent: Agent }) {
  const { t, i18n } = useTranslation();
  const tasks = useTaskDelegation(useOrgId(), agent);
  if (!tasks) return null;
  const { enabled, refused } = tasks;
  const label = t("githubApp.taskAgents.switch");
  return (
    <>
      <Gap />
      <GroupedList>
        {tasks.failed ? (
          <GroupedRow
            icon="issue"
            label={label}
            labelLines={0}
            sub={t("common.loadFailed")}
            subLines={0}
            action={{ label: t("common.retry"), onPress: tasks.retry, disabled: tasks.retrying }}
          />
        ) : enabled === undefined ? (
          <RowBones />
        ) : (
          <GroupedRow
            icon="issue"
            label={label}
            labelLines={0}
            status={t(
              tasks.blocked
                ? "githubApp.taskAgents.switchPrivate"
                : enabled
                  ? "githubApp.taskAgents.switchOn"
                  : "githubApp.taskAgents.switchOff",
            )}
            subLines={0}
            hint={{ name: t("common.about", { label }), text: t("githubApp.taskAgents.switchHint") }}
            toggle={enabled}
            disabled={tasks.saving || tasks.blocked}
            onPress={() => tasks.set(!enabled)}
          />
        )}
      </GroupedList>
      {refused ? (
        <GroupedFooter>
          {refused.stale ? t("githubApp.taskAgents.switchStale") : errorText(t, refused.error, i18n.language)}
        </GroupedFooter>
      ) : null}
    </>
  );
}
