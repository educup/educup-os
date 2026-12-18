import { useGithubBookmarks, useOpenGithubBookmark } from "@agenteschat/client/lib/github-bookmarks";
import { Button } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useOpenConversation } from "@/hooks/useOpenConversation";

export function SavedGithubLinks() {
  const { t, i18n } = useTranslation();
  const orgId = useOrg().org.id;
  const { saved, remove, busy } = useGithubBookmarks(orgId);
  const bookmark = useOpenGithubBookmark(orgId);
  const open = useOpenConversation();
  if (!saved.length) return null;
  return (
    <div>
      <strong>{t("common.githubSavedLinks")}</strong>
      {bookmark.state === "unavailable" && <span role="alert">{t("common.githubBookmarkUnavailable")}</span>}
      {saved.map((item) => {
        const name = new Date(item.savedAt).toLocaleString(i18n.language) + (item.link ? ` · #${item.link}` : "");
        return (
          <div key={JSON.stringify([item.messageId, item.link, item.revision])}>
            <Button
              variant="ghost"
              disabled={bookmark.state === "checking"}
              onClick={() => void bookmark.open(item, open)}
            >
              {name}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => remove(item)}>
              {t("common.removeName", { name })}
            </Button>
          </div>
        );
      })}
    </div>
  );
}
