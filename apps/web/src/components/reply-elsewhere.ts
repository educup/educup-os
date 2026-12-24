import { addDm, type DirectMessage, keys, type Message } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { privateReplyTo } from "@agenteschat/client/lib/reply";
import { replyDraftKey, setReplyDraft } from "@agenteschat/client/lib/reply-draft";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";

/**
 * "Reply privately" (ADR 0334): what opens my DM with who wrote the message, its composer answering it over whatever I
 * had typed there. Asked as the menu opens; null where it isn't offered. Someone who can't be written to after all (a
 * block) says so here, and nothing moves.
 */
export function useReplyPrivately(message: Message): () => (() => void) | null {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const api = useApi();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  return () => {
    const dms = qc.getQueryData<DirectMessage[]>(keys.dms(org.id));
    const target = privateReplyTo(message, {
      org,
      meId: me.user.id,
      agentOf: (id) => dir.agentById.get(id),
      isMember: (id) => dir.memberById.has(id),
      dms,
    });
    if (!target) return null;
    return () => {
      const known = dms?.find((d) =>
        "agentId" in target
          ? d.with.type === "agent" && d.with.id === target.agentId
          : d.with.type === "person" && d.with.id === target.userId,
      );
      void (known ? Promise.resolve({ channelId: known.channelId, dm: undefined }) : api.dms.open(org.id, target))
        .then(({ channelId, dm }) => {
          if (dm) addDm(qc, org.id, dm);
          setReplyDraft(replyDraftKey(me.user.id, channelId), message);
          return "agentId" in target
            ? navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId: org.id, agentId: target.agentId } })
            : navigate({ to: "/org/$orgId/dm/person/$userId", params: { orgId: org.id, userId: target.userId } });
        })
        .catch((error: unknown) => toast.show(errorText(t, error, i18n.language), "error"));
    };
  };
}
