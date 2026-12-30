import { useTaskDelegation } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { Button, SettingRow, Switch } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { GlyphTile } from "@/components/AccessLevels";
import { LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useAgentEdit } from "./context";

/**
 * Aplicativos → whether a shared agent may manage tasks in connected GitHub projects (ADR 0325), off until an
 * administrator who manages agents turns it on. Saves at once, outside the page's save bar. What it may do is each
 * project's (`TaskAgents`). Nobody else has the row.
 */
export function TaskDelegationRow() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const { agent } = useAgentEdit();
  const tasks = useTaskDelegation(org.id, agent);
  if (!tasks) return null;
  const { enabled, refused } = tasks;
  const title = t("githubApp.taskAgents.switch");
  return (
    <SettingRow
      mark={<GlyphTile icon="issue" />}
      title={title}
      hint={{ name: t("common.about", { label: title }), text: t("githubApp.taskAgents.switchHint") }}
      status={
        refused ? (
          <span role="alert">
            {refused.stale ? t("githubApp.taskAgents.switchStale") : errorText(t, refused.error, i18n.language)}
          </span>
        ) : tasks.failed ? (
          <span role="alert">{t("common.loadFailed")}</span>
        ) : enabled === undefined ? undefined : tasks.blocked ? (
          t("githubApp.taskAgents.switchPrivate")
        ) : (
          t(enabled ? "githubApp.taskAgents.switchOn" : "githubApp.taskAgents.switchOff")
        )
      }
    >
      {tasks.failed ? (
        <Button size="sm" loading={tasks.retrying} onClick={tasks.retry}>
          {t("common.retry")}
        </Button>
      ) : enabled === undefined ? (
        <LoadingLine width={40} />
      ) : (
        <Switch checked={enabled} disabled={tasks.saving || tasks.blocked} onCheckedChange={tasks.set} />
      )}
    </SettingRow>
  );
}
