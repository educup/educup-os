import { type SavedMessage, useKeepMessage, type useSavedMessages } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { plainLine } from "@agenteschat/client/lib/markdown";
import { mediaWord } from "@agenteschat/client/lib/media";
import { latestText } from "@agenteschat/client/lib/message-body";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, EmptyState, LIST_AVATAR, ListRow, SkeletonList, Text, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { chatHref } from "../links/logic";
import { useWarm } from "../links/warm";
import { useWhenLabel } from "../reminders/RemindSheet";
import { chooseAction } from "../settings/parts";
import { Face } from "../shared/Face";
import { LoadFailed, NoResults } from "../shared/FirstUse";
import { useDirectory, useOrgId, useWhen } from "../shared/hooks";

/**
 * "Saved" (ADR 0332), as the web's: the messages I keep, the last kept first, also the ones I only asked to be
 * reminded of, and when. A tap opens the message where it was said, to read around it and answer; a hold lets it go or
 * takes its reminder back.
 */
export function InboxSaved({
  saved,
  onClear,
}: {
  saved: ReturnType<typeof useSavedMessages>;
  /** Only those from one source are listed: the way back to all of them. */
  onClear?: () => void;
}) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const when = useWhen();
  const whenLabel = useWhenLabel();
  const warm = useWarm();
  const toast = useToast();
  const { mutate: keep } = useKeepMessage(orgId);
  if (saved.isPending) return <SkeletonList rows={3} />;
  if (!saved.items) return <LoadFailed onRetry={() => void saved.refetch()} size="page" />;
  if (saved.items.length === 0 && !saved.hasNextPage)
    return onClear ? (
      <NoResults
        size="page"
        icon="filter"
        title={t("notifications.noneHere")}
        label={t("filters.clearAll")}
        onPress={onClear}
      />
    ) : (
      <EmptyState
        size="page"
        icon="bookmark"
        title={t("savedMessages.emptyTitle")}
        subtitle={t("savedMessages.empty")}
      />
    );
  const actionsOf = (m: SavedMessage) => {
    const onError = (e: unknown) => toast({ title: errorText(t, e), icon: "x" });
    return [
      ...(m.remindAt
        ? [
            {
              name: "reminder",
              label: t("savedMessages.removeReminder"),
              icon: "clock" as const,
              onPress: () => keep({ messageId: m.messageId, remindAt: null }, { onError }),
            },
          ]
        : []),
      {
        name: "saved",
        label: t(m.saved ? "savedMessages.unsave" : "savedMessages.save"),
        icon: "bookmark" as const,
        onPress: () => keep({ messageId: m.messageId, saved: !m.saved }, { onError }),
      },
    ];
  };
  return (
    <>
      {saved.items.map((m, i) => {
        const href = chatHref(m.channelId, m.threadId, m.messageId);
        const words = plainLine(latestText(t, m) ?? "") || (m.media ? mediaWord(t, m.media) : "");
        const actions = actionsOf(m);
        return (
          <ListRow
            key={m.messageId}
            onPress={() => router.push(href)}
            onTouchStart={() => warm(href)}
            onLongPress={() => chooseAction(t("notifications.filter.saved"), actions, t("mobile.common.cancel"))}
            accessibilityRole="button"
            accessibilityActions={actions.map(({ name, label }) => ({ name, label }))}
            onAccessibilityAction={(e) => actions.find((a) => a.name === e.nativeEvent.actionName)?.onPress()}
            divider={i > 0}
            leading={<Face who={m.author} size={LIST_AVATAR} live={false} />}
            title={dir.nameOf(m.author)}
            time={when.short(m.createdAt)}
            over={
              m.remindAt ? (
                <Text variant="small" tone="muted">
                  {t("savedMessages.reminderAt", { when: whenLabel(new Date(m.remindAt)) })}
                </Text>
              ) : undefined
            }
            sub={words || t("savedMessages.noWords")}
          />
        );
      })}
      {saved.hasNextPage ? (
        <View style={styles.more}>
          <Button
            variant="secondary"
            size="sm"
            label={t("mobile.activity.more")}
            loading={saved.isFetchingNextPage}
            onPress={() => {
              if (!saved.isFetchingNextPage) void saved.fetchNextPage();
            }}
          />
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  more: { alignItems: "center", paddingVertical: 12 },
});
