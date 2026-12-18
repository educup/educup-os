import { useGithubBookmarks, useOpenGithubBookmark } from "@agenteschat/client/lib/github-bookmarks";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { Button, Text } from "@/ui";
import { router } from "@/ui/navigation";
import { chatHref } from "../links/logic";
import { useOrgId } from "../shared/hooks";

export function SavedGithubLinks() {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const { saved, remove, busy } = useGithubBookmarks(orgId);
  const bookmark = useOpenGithubBookmark(orgId);
  if (!saved.length) return null;
  return (
    <View>
      <Text>{t("common.githubSavedLinks")}</Text>
      {bookmark.state === "unavailable" && <Text>{t("common.githubBookmarkUnavailable")}</Text>}
      {saved.map((item) => {
        const name = new Date(item.savedAt).toLocaleString(i18n.language) + (item.link ? ` · #${item.link}` : "");
        return (
          <View key={JSON.stringify([item.messageId, item.link, item.revision])}>
            <Button
              variant="text"
              label={name}
              disabled={bookmark.state === "checking"}
              onPress={() =>
                void bookmark.open(item, (savedItem) =>
                  router.push(chatHref(savedItem.channelId, savedItem.threadId, savedItem.messageId)),
                )
              }
            />
            <Button
              variant="text"
              label={t("common.removeName", { name })}
              disabled={busy}
              onPress={() => remove(item)}
            />
          </View>
        );
      })}
    </View>
  );
}
