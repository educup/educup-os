import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useApi } from "../api/context";
import { useMe, useSetChatPrefs } from "../api/queries";
import type { ChatPrefs } from "./chat-look";
import type { GithubPlace } from "./github-draft";

type Saved = NonNullable<ChatPrefs["githubBookmarks"]>[number];
export function sameGithubLink(item: Saved, place: GithubPlace) {
  return item.messageId === place.id && item.link === place.link && item.revision === place.revision;
}

/** A bookmark opens the source message through its normal ACL, never a stored preview. */
export function useGithubBookmarks(orgId: string) {
  const saved = useMe().data?.organizations.find((org) => org.id === orgId)?.chatPrefs?.githubBookmarks ?? [];
  const change = useSetChatPrefs(orgId);
  return {
    saved,
    busy: change.isPending,
    includes: (place: GithubPlace) => saved.some((item) => sameGithubLink(item, place)),
    remove: (target: Saved) => change.mutate({ githubBookmarks: saved.filter((item) => item !== target) }),
    save: (place: GithubPlace) =>
      change.mutate({
        githubBookmarks: [
          {
            messageId: place.id,
            channelId: place.channelId,
            threadId: place.threadId,
            link: place.link,
            revision: place.revision,
            savedAt: new Date().toISOString(),
          },
          ...saved.filter((item) => !sameGithubLink(item, place)),
        ].slice(0, 100),
      }),
  };
}

// Session-only, including across virtualized row remounts. Store no URLs, credentials or preview text.
const hidden = new Set<string>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function useHiddenGithubLink(orgId: string | null | undefined, place: GithubPlace) {
  const user = useMe().data?.user.id;
  const key = JSON.stringify([orgId, user, place.id, place.revision, place.link]);
  const isHidden = useSyncExternalStore(
    subscribe,
    () => hidden.has(key),
    () => false,
  );
  return [
    isHidden,
    () => {
      hidden.add(key);
      if (hidden.size > 500) hidden.delete(hidden.values().next().value ?? "");
      for (const listener of listeners) listener();
    },
  ] as const;
}

export function useOpenGithubBookmark(orgId: string) {
  const api = useApi();
  const viewer = useMe().data?.user.id;
  const [state, set] = useState<"ready" | "checking" | "unavailable">("ready");
  const generation = useRef(0);
  useEffect(() => {
    set(api.links?.verifyGithubBookmark && orgId && viewer ? "ready" : "unavailable");
    return () => {
      generation.current++;
    };
  }, [api, orgId, viewer]);
  return {
    state,
    open: async (item: Saved, navigate: (saved: Saved) => void) => {
      const mine = ++generation.current;
      set("checking");
      const { messageId, channelId, threadId, revision } = item;
      const result =
        !!viewer &&
        (await api.links
          ?.verifyGithubBookmark?.(orgId, { messageId, channelId, threadId, revision })
          .catch(() => null));
      if (generation.current !== mine) return;
      if (result === false || !result?.current) {
        set("unavailable");
        return;
      }
      set("ready");
      navigate(item);
    },
  };
}
