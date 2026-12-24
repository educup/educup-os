import { dmsQuery, keys, type Message, useApi } from "@agenteschat/client";
import { replyDraftKey, setReplyDraft } from "@agenteschat/client/lib/reply-draft";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { router } from "@/ui/navigation";
import { requestComposerText } from "../chat/composer-request";
import { useChatOpener } from "../chats/split";
import { chatHref } from "../links/logic";
import { useErrorToast, useMeId, useOrgId } from "../shared/hooks";
import { closeSheetsAndOpen } from "./parts";

/**
 * Opens (or creates) the direct conversation with an agent or a person, closing the sheets on the way. `compose`: the
 * conversation opens ready to type (its composer focused), with `text` in it when given. `replace`: the screen it is opened from gives way to it
 * ("New", pushed over the tabs: back from the conversation goes to the tabs, with no pop and push between). `push`:
 * pushed over the screen it is opened from, which back returns to (a list's row). `answering`: its next message answers
 * this one, from another conversation (a private reply, ADR 0334). A
 * conversation already in the list opens at once, with no round trip.
 */
export function useOpenDm() {
  const api = useApi();
  const orgId = useOrgId();
  const meId = useMeId();
  const qc = useQueryClient();
  const failed = useErrorToast();
  // Beside the list (ADR 0212) the conversation opens in the split's pane instead of being pushed.
  const opener = useChatOpener();
  return useCallback(
    (
      target: { agentId: string } | { userId: string },
      how: { compose?: boolean; text?: string; replace?: boolean; push?: boolean; answering?: Message } = {},
    ) => {
      const known = qc
        .getQueryData(dmsQuery(api, orgId).queryKey)
        ?.find((d) =>
          "agentId" in target
            ? d.with.type === "agent" && d.with.id === target.agentId
            : d.with.type === "person" && d.with.id === target.userId,
        );
      return (known ? Promise.resolve({ channelId: known.channelId }) : api.dms.open(orgId, target))
        .then(({ channelId }) => {
          void qc.invalidateQueries({ queryKey: keys.dms(orgId) });
          if (how.answering && meId) setReplyDraft(replyDraftKey(meId, channelId), how.answering);
          if (how.compose) requestComposerText(channelId, how.text ?? "");
          if (how.replace) router.replace(chatHref(channelId));
          else if (how.push) router.push(chatHref(channelId));
          else if (opener) opener.open({ channelId, threadId: null });
          else closeSheetsAndOpen(chatHref(channelId));
        })
        .catch(failed);
    },
    [api, orgId, meId, qc, failed, opener],
  );
}
