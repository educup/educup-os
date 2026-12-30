import type { TaskAgentsEditor } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { TASK_ACTIONS } from "@agenteschat/client/lib/task-delegation";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, GroupedFooter, GroupedHeader, GroupedList, GroupedRow, Locked, SCREEN_X } from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { RowBones } from "../roles/parts";
import { useUnsavedGuard } from "../settings/parts";
import { LoadFailed } from "../shared/FirstUse";

/**
 * The web's "Agent permissions" of a project shared as tasks (ADR 0325), in the project's own page: the agents as a
 * list, then the one picked with its private repositories and each change it may make. Nothing is sent until Save, and
 * another agent waits until this one's choice is saved or discarded.
 */
export function TaskAgents({ editor: e }: { editor: TaskAgentsEditor }) {
  const { t } = useTranslation();
  useUnsavedGuard(e.unsaved);
  return (
    <>
      <GroupedList>
        <GroupedRow
          label={t("githubApp.taskAgents.heading")}
          labelLines={0}
          expanded={e.open}
          disabled={e.unsaved || e.saving || e.revoking}
          onPress={() => e.setOpen(!e.open)}
        />
      </GroupedList>
      {e.open ? (
        <>
          <GroupedFooter>{t("githubApp.taskAgents.intro")}</GroupedFooter>
          {e.error ? (
            <LoadFailed size="inline" onRetry={e.retry} busy={e.retrying} />
          ) : !e.ready ? (
            <GroupedList>
              <RowBones />
              <RowBones name={56} />
            </GroupedList>
          ) : e.agents.length === 0 ? (
            <GroupedFooter>{t("githubApp.taskAgents.none")}</GroupedFooter>
          ) : (
            <Permissions editor={e} />
          )}
        </>
      ) : null}
    </>
  );
}

function Permissions({ editor: e }: { editor: TaskAgentsEditor }) {
  const { t, i18n } = useTranslation();
  const { agent, outcome } = e;
  // One picked: it stays alone, and a tap on it goes back to the list.
  const listed = agent ? e.agents.filter((a) => a.id === agent.id) : e.agents;
  const shown = !!agent && (agent.enabled || agent.access);
  return (
    <>
      <Locked when={e.saving || e.revoking}>
        <GroupedHeader>{t(agent ? "githubApp.taskAgents.agent" : "githubApp.taskAgents.pick")}</GroupedHeader>
        <GroupedList>
          {listed.map((a) => (
            <GroupedRow
              key={a.id}
              icon="agent"
              label={a.name}
              labelLines={0}
              sub={[
                t(a.access ? "githubApp.taskAgents.has" : "githubApp.taskAgents.hasNone"),
                ...(a.enabled ? [] : [t("githubApp.taskAgents.off")]),
              ].join(" · ")}
              subLines={0}
              {...(agent ? { menu: true } : { chevron: true })}
              disabled={!e.chooses}
              onPress={() => e.choose(agent ? "" : a.id)}
            />
          ))}
        </GroupedList>
        {agent && !agent.enabled ? (
          <>
            <GroupedFooter>
              {t("githubApp.taskAgents.offHow", { name: agent.name, setting: t("githubApp.taskAgents.switch") })}
            </GroupedFooter>
            <GroupedList>
              <GroupedRow
                label={t("githubApp.taskAgents.openAgent")}
                chevron
                onPress={() =>
                  router.push({ pathname: "/agent-view/[id]", params: { id: agent.id, v: "access" } } as never)
                }
              />
            </GroupedList>
          </>
        ) : null}
        {agent?.enabled && e.paused ? <GroupedFooter>{t("githubApp.taskAgents.paused")}</GroupedFooter> : null}
        {shown && e.repositories.length === 0 ? (
          <GroupedFooter>{t("githubApp.taskAgents.noRepositories")}</GroupedFooter>
        ) : null}
        {shown && e.repositories.length > 0 ? (
          <>
            <GroupedHeader>{t("githubApp.taskAgents.repositories")}</GroupedHeader>
            <GroupedList>
              {e.repositories.map((r) => (
                <GroupedRow
                  key={r.id}
                  label={r.name}
                  labelLines={0}
                  checked={e.hasRepository(r.id)}
                  many
                  disabled={!e.editable}
                  onPress={() => e.toggleRepository(r.id)}
                />
              ))}
            </GroupedList>
          </>
        ) : null}
        {shown && e.repositories.length > 0 ? (
          <>
            <GroupedHeader>{t("githubApp.taskAgents.actions")}</GroupedHeader>
            <GroupedList>
              {TASK_ACTIONS.map((action) => (
                <GroupedRow
                  key={action}
                  label={t(`githubApp.taskAgents.action_${action}`)}
                  labelLines={0}
                  checked={e.hasAction(action)}
                  many
                  disabled={!e.editable}
                  onPress={() => e.toggleAction(action)}
                />
              ))}
            </GroupedList>
          </>
        ) : null}
      </Locked>
      {agent && outcome ? (
        <GroupedFooter>
          {outcome.kind === "failed"
            ? errorText(t, outcome.error, i18n.language)
            : t(`githubApp.taskAgents.${outcome.kind}`, { name: agent.name })}
        </GroupedFooter>
      ) : null}
      {e.unsaved ? (
        <GroupedFooter>
          {t(e.incomplete ? "githubApp.taskAgents.incomplete" : "githubApp.taskAgents.unsaved")}
        </GroupedFooter>
      ) : null}
      {agent && (e.gives || agent.access || e.unsaved) ? (
        <View style={styles.acts}>
          {e.gives ? (
            <Button
              variant="primary"
              wide
              label={t("githubApp.taskAgents.save")}
              loading={e.saving}
              disabled={!e.saves}
              onPress={e.save}
            />
          ) : null}
          {e.unsaved ? (
            <Button variant="ghost" wide label={t("common.discard")} disabled={e.saving} onPress={e.discard} />
          ) : agent.access ? (
            <Button
              variant="ghost"
              wide
              label={t("githubApp.taskAgents.revoke")}
              loading={e.revoking}
              disabled={!e.revokes}
              onPress={e.revoke}
            />
          ) : null}
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  acts: { gap: SPACE[2], paddingHorizontal: SCREEN_X, paddingTop: SPACE[3] },
});
