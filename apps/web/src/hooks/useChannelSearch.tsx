import { type Channel, useChannelsPick, useHidesAdminChannels } from "@agenteschat/client";
import { browsableChannels } from "@agenteschat/client/lib/channel-access";
import { channelOptions } from "@agenteschat/client/lib/channel-refs";
import { pickedFrom } from "@agenteschat/client/lib/picked-from";
import { type ComposerSuggestion, Icon } from "@agenteschat/ui";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";

/**
 * What a suggestion shows of each channel, in an order of its own: the conversation holds this search, and the whole
 * list moves at every message that comes in any other.
 */
const suggested = (hideAdminChannels: boolean) =>
  pickedFrom(
    (c: Channel) => {
      const [seen] = browsableChannels([c], { hideAdminChannels });
      if (!seen) return null;
      const { id, name, topic, visibility, isMember } = seen;
      return { id, name, topic, visibility, isMember };
    },
    (channels) => channels.filter((c) => c !== null).sort((a, b) => (a.id < b.id ? -1 : 1)),
  );
/** One for every field that suggests channels: the page's composer and its panels ask the same. */
const everyChannel = suggested(false);
const notHidden = suggested(true);

/**
 * "#" suggestions: the channels I can see (`channelOptions`) less the ones I hide (`browsableChannels`), each with its
 * topic, the ones I'm not in say so.
 */
export function useChannelSearch() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const hideAdminChannels = useHidesAdminChannels(org.id);
  const channels = useChannelsPick(org.id, hideAdminChannels ? notHidden : everyChannel);
  return useCallback(
    (query: string): ComposerSuggestion[] =>
      channelOptions(query, channels ?? []).map((c) => ({
        key: `channel:${c.id}`,
        insert: c.name,
        label: `#${c.name}`,
        description: c.topic || undefined,
        leading: <Icon name={c.visibility === "private" ? "lock" : "channel"} size={16} />,
        note: c.isMember ? undefined : t("channelRefs.notMember"),
      })),
    [channels, t],
  );
}
