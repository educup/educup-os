import type { Credential } from "@agenteschat/client";
import { keys, useAgents, useApi, useModels, usePersonalKeyOverview, useRemovePersonalKey } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { formatUsd } from "@agenteschat/client/lib/format";
import { PROVIDERS } from "@agenteschat/client/lib/providers";
import { agentOnKey } from "@agenteschat/client/lib/right-hand";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import { useOrg } from "@/providers/org";
import { GroupedFooter, GroupedHeader, GroupedList, GroupedRow, ProviderLogo, useToast } from "@/ui";
import { chooseAction, Gap } from "../settings/parts";
import { useMeId } from "../shared/hooks";
import { useSheet } from "../shared/SheetHost";
import { KeyPrompt } from "./KeyRows";
import { usePlanHold } from "./parts";

/** The person's own keys (ADR 0283 §8), for their personal agents: added, given to one, replaced and removed here. */
export function PersonalKeysSection() {
  const { t, i18n } = useTranslation();
  const { org, orgId } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const sheet = useSheet();
  const toast = useToast();
  const keysQuery = usePersonalKeyOverview(orgId);
  const agents = useAgents(orgId);
  const models = useModels();
  const me = useMeId();
  const remove = useRemovePersonalKey(orgId);
  const held = usePlanHold(orgId, org) !== null;
  if (!keysQuery.data) return null;

  const fail = (error: unknown) => toast({ title: errorText(t, error), icon: "x" });
  const saved = async () => {
    await qc.invalidateQueries({ queryKey: keys.personalKeys(orgId) });
    void qc.invalidateQueries({ queryKey: keys.models });
    void qc.invalidateQueries({ queryKey: keys.aiStatus(orgId) });
    sheet.close();
  };
  const add = () =>
    chooseAction(
      t("settings.provider"),
      PROVIDERS.map((provider) => ({
        label: provider.label,
        onPress: () =>
          sheet.open(
            <KeyPrompt
              title={t("settings.addKey")}
              intro={provider.label}
              submitLabel={t("settings.saveKey")}
              onSubmit={async (apiKey) => {
                try {
                  if (!api.agents.addPersonalKey) return;
                  await api.agents.addPersonalKey(orgId, { provider: provider.id, label: provider.label, apiKey });
                  await saved();
                } catch (error) {
                  fail(error);
                }
              }}
            />,
          ),
      })),
      t("common.cancel"),
    );
  const assign = (key: Credential) => {
    const mine = (agents.data ?? []).filter(
      (agent) => agent.scope === "personal" && agent.ownerUserId === me && !agent.external,
    );
    chooseAction(
      key.label,
      mine.map((agent) => ({
        label: agent.name,
        onPress: () => {
          void agentOnKey(
            api,
            orgId,
            { id: agent.id, model: agent.model, brain: agent.brain?.kind },
            key,
            models.data?.models ?? [],
          ).then(async () => {
            void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
            void qc.invalidateQueries({ queryKey: keys.agentPages(orgId) });
            void qc.invalidateQueries({ queryKey: keys.agentBrain(orgId, agent.id) });
            await saved();
          }, fail);
        },
      })),
      t("common.cancel"),
    );
  };
  return (
    <>
      <Gap />
      <GroupedHeader>{t("settings.personalKeysTitle")}</GroupedHeader>
      <GroupedList>
        {keysQuery.data.credentials.map((key) => (
          <GroupedRow
            key={key.id}
            leading={<ProviderLogo id={key.provider} size="row" />}
            label={key.label}
            sub={t("settings.keyEndsIn", { hint: key.keyHint })}
            more
            onPress={() =>
              chooseAction(
                key.label,
                [
                  ...(held
                    ? []
                    : [
                        { label: t("settings.personalKeyAssign"), onPress: () => assign(key) },
                        {
                          label: t("settings.rotate"),
                          onPress: () =>
                            sheet.open(
                              <KeyPrompt
                                title={t("settings.rotateTitle", { label: key.label })}
                                intro={t("settings.rotateHelp")}
                                submitLabel={t("settings.saveKey")}
                                onSubmit={async (apiKey) => {
                                  try {
                                    if (!api.agents.rotatePersonalKey) return;
                                    await api.agents.rotatePersonalKey(orgId, key.id, { apiKey });
                                    await saved();
                                  } catch (error) {
                                    fail(error);
                                  }
                                }}
                              />,
                            ),
                        },
                      ]),
                  {
                    label: t("settings.remove"),
                    destructive: true,
                    onPress: () =>
                      Alert.alert(t("settings.removeTitle", { label: key.label }), t("settings.personalKeyRemoval"), [
                        { text: t("common.cancel"), style: "cancel" },
                        {
                          text: t("settings.remove"),
                          style: "destructive",
                          onPress: () => remove.mutate(key.id, { onError: fail }),
                        },
                      ]),
                  },
                ],
                t("common.cancel"),
              )
            }
          />
        ))}
        {!held && <GroupedRow icon="plus" label={t("settings.addKey")} onPress={add} />}
      </GroupedList>
      <GroupedFooter>
        {t("settings.personalKeysUsage", {
          tokens: new Intl.NumberFormat(i18n.language).format(keysQuery.data.usage.tokens),
          cost: formatUsd(i18n.language, keysQuery.data.usage.costUsd),
        })}
      </GroupedFooter>
    </>
  );
}
