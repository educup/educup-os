import { channelsQuery, type DirectMessage, keys, type Message, useApi } from "@agenteschat/client";
import { privateReplyTo } from "@agenteschat/client/lib/reply";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useOrg } from "@/providers/org";
import { useChatOpener } from "../chats/split";
import { useOpenDm } from "../new/useOpenDm";
import { useOrgId } from "../shared/hooks";
import { useRowDirectory, useRowMeId } from "./row-data";
import { useLatest } from "./screen/hooks";

/**
 * "Reply privately" (ADR 0334), read as a message's menu opens: what opens my DM with who wrote the message, its field answering it over whatever I had
 * typed there. Null where it isn't offered (`privateReplyTo`).
 */
export function useReplyPrivately(): (message: Message) => (() => void) | null {
  const orgId = useOrgId();
  const meId = useRowMeId();
  const dir = useRowDirectory();
  const qc = useQueryClient();
  const { org } = useOrg();
  const openDm = useOpenDm();
  const beside = useChatOpener() !== null;
  return useLatest((message: Message) => {
    const target = privateReplyTo(message, {
      org,
      meId,
      agentOf: (id) => dir.agentById.get(id),
      isMember: (id) => dir.memberById.has(id),
      dms: qc.getQueryData<DirectMessage[]>(keys.dms(orgId)),
    });
    // Pushed over this conversation, which back returns to; beside the list it opens in the pane.
    return target && (() => void openDm(target, { compose: true, answering: message, push: !beside }));
  });
}

/** Where a quote from another conversation is, after its author's name (" · #general"); "" when I don't see it. */
export function usePlaceName(channelId: string | undefined): string {
  const orgId = useOrgId();
  const name = useQuery({
    ...channelsQuery(useApi(), orgId),
    enabled: channelId !== undefined,
    select: (list) => list.find((c) => c.id === channelId)?.name,
  }).data;
  return channelId && name ? ` · #${name}` : "";
}
