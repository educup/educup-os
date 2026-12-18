import { useGithubBookmarks } from "@agenteschat/client/lib/github-bookmarks";
import { Button } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useOpenConversation } from "@/hooks/useOpenConversation";

export function SavedGithubLinks() {
  const { t, i18n } = useTranslation();
  const { saved, remove, busy } = useGithubBookmarks(useOrg().org.id);
  const open = useOpenConversation();
  if (!saved.length) return null;
  return (
    <div>
      <strong>{t("common.githubSavedLinks")}</strong>
      {saved.map((item) => {
        const name = new Date(item.savedAt).toLocaleString(i18n.language);
        return (
          <div key={item.messageId}>
            <Button variant="ghost" onClick={() => open(item)}>
              {name}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => remove(item.messageId)}>
              {t("common.removeName", { name })}
            </Button>
          </div>
        );
      })}
    </div>
  );
}
