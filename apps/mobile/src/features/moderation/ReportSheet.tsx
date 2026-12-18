import { useApi } from "@agenteschat/client";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import { Button, Text, useToast } from "@/ui";
import { LoadFailed } from "../shared/FirstUse";
import { useMeId } from "../shared/hooks";
import { PromptForm } from "../shared/PromptForm";
import { useSheet } from "../shared/SheetHost";

export function ReportSheet({
  orgId,
  target,
  name,
}: {
  orgId: string;
  target: { messageId: string; personId: string | null } | { userId: string };
  name: string;
}) {
  const api = useApi();
  const { t } = useTranslation();
  const toast = useToast();
  const sheet = useSheet();
  const userId = "userId" in target ? target.userId : target.personId;
  const title = t("messageId" in target ? "moderation.reportMessage" : "moderation.reportUser");
  return (
    <>
      <PromptForm
        title={title}
        intro={[name, t("moderation.contact")].filter(Boolean).join("\n")}
        placeholder={t("moderation.reason")}
        submitLabel={t("moderation.send")}
        limit={{ max: 1000 }}
        onSubmit={async (reason) => {
          try {
            await api.moderation.report(
              orgId,
              "messageId" in target ? { messageId: target.messageId, reason } : { userId: target.userId, reason },
            );
            sheet.close(() => toast({ title: t("moderation.sent") }));
          } catch {
            Alert.alert(t("moderation.failure"));
          }
        }}
      />
      {userId ? <BlockButton orgId={orgId} userId={userId} name={name} /> : null}
    </>
  );
}

function BlockButton({ orgId, userId, name }: { orgId: string; userId: string; name: string }) {
  const { t } = useTranslation();
  const { blockedIds, blocks, update, toggle } = useBlocks(orgId);
  if (blocks.isError) return <LoadFailed onRetry={() => void blocks.refetch()} />;
  return (
    <>
      <Text variant="footnote" tone="muted">
        {t("moderation.blockHint")}
      </Text>
      <Button
        wide
        variant="secondary"
        label={t(blockedIds?.has(userId) ? "moderation.unblock" : "moderation.block")}
        loading={update.isPending || blocks.isLoading}
        disabled={!blockedIds}
        onPress={() => toggle(userId, name)}
      />
    </>
  );
}

export function useBlocks(orgId: string) {
  const { t } = useTranslation();
  const api = useApi();
  const meId = useMeId();
  const blocks = useQuery({
    queryKey: ["org", orgId, "blocks", meId],
    queryFn: () => api.moderation.blocks(orgId),
    gcTime: 0,
    enabled: !!meId,
  });
  const update = useMutation({
    mutationFn: ({ userId, next }: { userId: string; next: boolean }) => api.moderation.block(orgId, userId, next),
    onSuccess: async () => {
      await blocks.refetch();
    },
    onError: () => Alert.alert(t("moderation.failure")),
  });

  const ids = useMemo(() => (blocks.data ? new Set(blocks.data) : null), [blocks.data]);
  const blockedIds = blocks.isError || blocks.isFetching || update.isPending ? null : ids;
  const toggle = (userId: string, name: string) => {
    if (!blockedIds || !meId || meId === userId) return;
    if (blockedIds.has(userId)) update.mutate({ userId, next: false });
    else
      Alert.alert(name, t("moderation.confirmBlock"), [
        { text: t("common.cancel"), style: "cancel" },
        { text: t("moderation.block"), style: "destructive", onPress: () => update.mutate({ userId, next: true }) },
      ]);
  };
  return { blockedIds, blocks, update, toggle };
}
