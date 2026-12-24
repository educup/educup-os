# 0334. Answering a message in another conversation

- Status: Accepted
- Date: 2026-12-24
- Code: `packages/engine/src/messages.ts` (`replyRefFor`), `packages/engine/src/quotes-elsewhere.ts`,
  `packages/client/src/lib/reply.ts`

## Context

A quote reply answered a message where it was said. Two answers belong somewhere else: the one meant only for who wrote
the message, and the one a thread reached that the whole channel should read. People copied the words by hand, which
lost who said them and the way back.

A quote shows the original's words to everyone who reads the conversation it is posted in, so quoting across
conversations can carry words out of a private one.

## Decision

1. **Two pairs of conversations, and no other.** "Reply privately" quotes a message of a channel or a thread in the
   main timeline of the DM between the sender and who wrote it. "Reply in channel" quotes a thread's message in the
   timeline of that same conversation. Any other pair is refused (`message.reply_elsewhere`). In both, whoever reads the
   quote wrote the words or already reads the conversation they were said in.
2. **The sender must read the original now**, by the check that opens it (`requireChannelAccess`, `visibleMessageSql`).
   One they can't read, one deleted and one that never was get the same answer (`message.reply_not_found`).
3. **Some words stay where they are.** A confidential thread's message (ADR 0190), one held to an audience (ADR 0283)
   and a personal agent's private card are never quoted elsewhere, not even by who may read them. An agent's reply that
   the channel's own timeline shows is quoted there as before.
4. **`meta.replyTo` gains `channelId`**, only when the original is in another conversation. The server writes it, with
   the excerpt, as it writes the rest: there is no table, and an app that doesn't know it draws the quote as any other.
   It names no channel: each app says the name if its reader sees that channel, and opening the original asks for access
   again.
5. **The quote follows its original.** An edit rewrites the excerpt, a deletion takes the quote's words away, and a
   thread marked confidential blanks what was quoted out of it before. They look only in the conversations that can hold
   a quote: the original's and its author's DMs, from the original's date on. Those DMs are told to read again
   (`message.revised` with the conversation alone).
6. **An agent gets the excerpt and no more.** A private reply starts its turn in the DM as any message there. The line
   above it says that the original is in another conversation. It isn't a way into that conversation: what the check on
   a person's "yes" reads (`answeredProposal`) and what an external agent is handed are the excerpt too.

## Consequences

- A group conversation can't be quoted to a third person: copying a link does that, and its reader needs access.
- A private reply can't go into one of the DM's threads.
- Deleting an old message of a very active agent reads that agent's DMs since then, with no index on the quoted id. A
  partial index on `replyTo.messageId` is the next step if it ever shows.
