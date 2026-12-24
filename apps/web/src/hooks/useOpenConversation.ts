import { type DirectMessage, keys } from "@agenteschat/client";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { useOrg } from "@/components/org-context";

/** A place in a conversation: its thread when it has one, at a message when one is named. */
export interface ConversationPlace {
  channelId: string;
  threadId?: string | null;
  messageId?: string | null;
}

/**
 * Opens a place in a conversation the reader reads: its thread, else a DM at its own address, else the
 * channel, at the message when one is named. The DM list is read then: who holds this isn't drawn again by it.
 */
export function useOpenConversation() {
  const { org } = useOrg();
  const qc = useQueryClient();
  const navigate = useNavigate();
  return useCallback(
    ({ channelId, threadId, messageId }: ConversationPlace) => {
      const search = messageId ? { m: messageId } : {};
      if (threadId) {
        void navigate({ to: "/org/$orgId/threads/$threadId", params: { orgId: org.id, threadId }, search });
        return;
      }
      const dm = qc.getQueryData<DirectMessage[]>(keys.dms(org.id))?.find((d) => d.channelId === channelId);
      if (dm?.with.type === "person") {
        void navigate({ to: "/org/$orgId/dm/person/$userId", params: { orgId: org.id, userId: dm.with.id }, search });
        return;
      }
      if (dm) {
        void navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId: org.id, agentId: dm.with.id }, search });
        return;
      }
      void navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: org.id, channelId }, search });
    },
    [qc, navigate, org.id],
  );
}
