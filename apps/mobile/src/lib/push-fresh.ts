import type { QueryClient } from "@tanstack/react-query";
import type { PushData } from "./push-payload";

/**
 * A tapped notification says something was said where it opens: the messages this phone holds of that conversation are
 * from before it, however lately they were read. Its lists are read again, now where one is on screen, else as it
 * opens. Without it, a conversation read moments before the app was left opened as it was, without the very message
 * that was tapped, until the socket was back.
 */
export function readPushedPlace(qc: QueryClient, { orgId, channelId, dmId }: PushData): void {
  const channel = channelId ?? dmId;
  if (!orgId || !channel) return;
  void qc.invalidateQueries({
    queryKey: ["org", orgId, "channel", channel],
    predicate: ({ queryKey }) => queryKey[4] === "messages" || queryKey[4] === "thread",
  });
}
