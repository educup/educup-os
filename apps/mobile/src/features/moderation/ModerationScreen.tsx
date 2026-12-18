import { keys, useApi } from "@agenteschat/client";
import { formatShortDate, formatTime } from "@agenteschat/client/lib/format";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Alert, View } from "react-native";
import { useOrg } from "@/providers/org";
import { EmptyState, GroupedHeader, GroupedList, GroupedRow, Text, useToast } from "@/ui";
import { RowBones } from "../roles/parts";
import { Gap, ReadOnlyNote, SettingsPage } from "../settings/parts";
import { LoadFailed } from "../shared/FirstUse";
import { useMeId } from "../shared/hooks";
import { canModerate, reviewActions } from "./logic";

type Decision = { id: string; action: "dismiss" | "delete" | "suspend" | "restore" };

export function ModerationScreen() {
  const { org, orgId } = useOrg();
  const meId = useMeId();
  const { t, i18n } = useTranslation();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const admin = canModerate(org) && !!meId;
  // Reports can include private text. Never display the previous viewer's queue, even briefly.
  const queue = useQuery({
    queryKey: ["moderation", orgId, meId],
    queryFn: () => api.moderation.queue(orgId),
    enabled: admin,
    gcTime: 0,
    retry: false,
  });
  const write = useMutation({
    mutationFn: ({ id, action }: Decision) =>
      action === "restore" ? api.moderation.restore(orgId, id) : api.moderation.resolve(orgId, id, action),
    onSettled: async (_, error, decision) => {
      if (error) toast({ title: t("moderation.failure"), icon: "x" });
      if (decision.action === "restore" || decision.action === "suspend") {
        void qc.invalidateQueries({ queryKey: keys.people(orgId) });
        void qc.invalidateQueries({ queryKey: keys.members(orgId) });
      }
      await queue.refetch();
    },
  });
  const confirm = (decision: Decision, name: string) => {
    const { action } = decision;
    const text = t(
      action === "restore"
        ? "moderation.confirmRestore"
        : action === "delete"
          ? "moderation.confirmDelete"
          : "moderation.confirmSuspend",
    );
    Alert.alert(name, text, [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t(`moderation.${action}`),
        style: action === "restore" ? "default" : "destructive",
        onPress: () => write.mutate(decision),
      },
    ]);
  };
  const data = queue.data;
  const title = t("moderation.title");
  if (!admin)
    return (
      <SettingsPage title={title}>
        <ReadOnlyNote />
      </SettingsPage>
    );
  return (
    <SettingsPage title={title} onRefresh={() => queue.refetch()} locked={write.isPending} busy={write.isPending}>
      <Gap />
      {queue.isError ? (
        <LoadFailed onRetry={() => void queue.refetch()} />
      ) : !data ? (
        <GroupedList>
          <RowBones />
        </GroupedList>
      ) : (
        <>
          <GroupedHeader>{t("moderation.reports")}</GroupedHeader>
          {data.reports.length === 0 ? <EmptyState title={t("moderation.empty")} icon="flag" size="inline" /> : null}
          {data.reports.map((r) => {
            const { remove, suspend } = reviewActions(r, meId);
            return (
              <View key={r.id} style={{ gap: 8, marginBottom: 16 }}>
                <Text variant="footnote" tone="muted">
                  {formatShortDate(i18n.language, r.createdAt, true)} {formatTime(i18n.language, r.createdAt)}
                </Text>
                <Text variant="body">
                  {t("moderation.reportedBy")} · {r.reporterName}
                </Text>
                <Text variant="body">{r.reason}</Text>
                <Text variant="body">
                  {t("moderation.target")} · {r.targetName}
                </Text>
                {r.body ? (
                  <Text variant="body" tone="ink2">
                    {r.body}
                  </Text>
                ) : null}
                <GroupedList>
                  <GroupedRow
                    icon="check"
                    label={t("moderation.dismiss")}
                    onPress={() => write.mutate({ id: r.id, action: "dismiss" })}
                  />
                  {remove ? (
                    <GroupedRow
                      icon="trash"
                      danger
                      label={t("moderation.delete")}
                      onPress={() => confirm({ id: r.id, action: "delete" }, r.targetName)}
                    />
                  ) : null}
                  {suspend ? (
                    <GroupedRow
                      icon="lock"
                      danger
                      label={t("moderation.suspend")}
                      onPress={() => confirm({ id: r.id, action: "suspend" }, r.targetName)}
                    />
                  ) : null}
                </GroupedList>
              </View>
            );
          })}
          {data.suspended.length ? (
            <>
              <GroupedHeader>{t("moderation.suspended")}</GroupedHeader>
              <GroupedList>
                {data.suspended.map((p) => (
                  <GroupedRow
                    key={p.userId}
                    label={p.name}
                    sub={t("moderation.restore")}
                    onPress={() => confirm({ id: p.userId, action: "restore" }, p.name)}
                  />
                ))}
              </GroupedList>
            </>
          ) : null}
        </>
      )}
    </SettingsPage>
  );
}
