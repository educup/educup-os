import { useMe, useSetChatPrefs } from "../api/queries";
import type { GithubPlace } from "./github-draft";

/** A bookmark opens the source message through its normal ACL, never a stored preview. */
export function useGithubBookmarks(orgId: string) {
  const saved = useMe().data?.organizations.find((org) => org.id === orgId)?.chatPrefs?.githubBookmarks ?? [];
  const change = useSetChatPrefs(orgId);
  return {
    saved,
    busy: change.isPending,
    remove: (id: string) => change.mutate({ githubBookmarks: saved.filter((item) => item.messageId !== id) }),
    save: ({ channelId, threadId, id }: GithubPlace) =>
      change.mutate({
        githubBookmarks: [
          { messageId: id, channelId, threadId, savedAt: new Date().toISOString() },
          ...saved.filter((item) => item.messageId !== id),
        ].slice(0, 100),
      }),
  };
}
