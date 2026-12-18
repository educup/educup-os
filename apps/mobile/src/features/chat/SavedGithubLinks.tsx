import { useGithubBookmarks } from "@agenteschat/client/lib/github-bookmarks";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { Button, Text } from "@/ui";
import { router } from "@/ui/navigation";
import { chatHref } from "../links/logic";
import { useOrgId } from "../shared/hooks";

export function SavedGithubLinks() {
  const { t, i18n } = useTranslation();
  const { saved, remove, busy } = useGithubBookmarks(useOrgId());
  if (!saved.length) return null;
  return (
    <View>
      <Text>{t("common.githubSavedLinks")}</Text>
      {saved.map((item) => {
        const name = new Date(item.savedAt).toLocaleString(i18n.language);
        return (
          <View key={item.messageId}>
            <Button
              variant="text"
              label={name}
              onPress={() => router.push(chatHref(item.channelId, item.threadId, item.messageId))}
            />
            <Button
              variant="text"
              label={t("common.removeName", { name })}
              disabled={busy}
              onPress={() => remove(item.messageId)}
            />
          </View>
        );
      })}
    </View>
  );
}
