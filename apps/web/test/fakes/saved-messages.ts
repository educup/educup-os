/**
 * Test fake — what a person keeps (ADR 0332, `/saved-messages`): over `state.kept`, the last kept first, each with its
 * message's words from `state.messages`. A message neither saved nor with a reminder isn't kept.
 */
import type { ApiClient, KeptMessage, Message } from "@agenteschat/client";
import { MockNotFoundError } from "./context";

/** Whether the message is from the source, named as the inbox's filter names it. */
const from = (m: Message, scope: string) => {
  const [kind, id] = scope.split(":");
  if (kind === "threads") return Boolean(m.threadId);
  if (kind === "channel") return m.channelId === id;
  return (m.author.type === "agent") === (kind === "agent") && (!id || m.author.id === id);
};

export function createFakeSavedMessages(
  state: { kept?: KeptMessage[]; messages: Message[] },
  log: (method: string, ...args: unknown[]) => void,
): NonNullable<ApiClient["savedMessages"]> {
  const kept = () => structuredClone(state.kept ?? []);
  return {
    state: async () => ({ items: kept() }),
    list: async (_orgId, _cursor, scope) => ({
      items: kept().flatMap((k) => {
        const m = state.messages.find((x) => x.id === k.messageId && !x.deletedAt);
        if (!m || (scope && !from(m, scope))) return [];
        return {
          ...k,
          channelId: m.channelId,
          threadId: m.threadId ?? null,
          author: { type: m.author.type === "agent" ? ("agent" as const) : ("person" as const), id: m.author.id },
          text: m.body,
          createdAt: m.createdAt,
          keptAt: m.createdAt,
        };
      }),
      nextCursor: null,
    }),
    keep: async (orgId, messageId, change) => {
      log("savedMessages.keep", orgId, messageId, change);
      if (!state.messages.some((m) => m.id === messageId)) throw new MockNotFoundError("message");
      const had = state.kept?.find((k) => k.messageId === messageId);
      const now: KeptMessage = { messageId, saved: false, remindAt: null, ...had, ...change };
      const rest = (state.kept ?? []).filter((k) => k !== had);
      state.kept = now.saved || now.remindAt ? [now, ...rest] : rest;
      return structuredClone(now);
    },
  };
}
