# 0332. Saved messages and private reminders

- Status: Accepted
- Date: 2026-12-23
- Code: `packages/engine/src/saved-messages.ts`, `packages/db/src/schema/saved.ts`,
  `apps/server/src/routes/app/saved-messages.ts`

## Context

A person reads something they can't act on now, often said between others: they want to find it again, or to be told of
it later, and answer it then. The inbox holds only what was addressed to them. The phone had "Remind me about this", but
an agent posted the reminder in the conversation, where everyone read it, and only where there was an agent.

## Decision

1. **Anyone keeps any message they may read**, whoever it was for: saved, reminded of at a time, or both
   (`saved_messages`, one row per person and message). The two are apart: a reminder that came leaves the message saved
   if it was, and one kept only for its reminder goes with it.
2. **It is theirs alone.** No route, event or list says to anyone else, the message's author included, that it is kept.
   Their own devices hear `saved_messages.changed`, which names no message.
3. **No words are stored.** Each read takes the message as this person may read it then: one deleted, in a conversation
   they left, or held to an audience they aren't in, isn't shown and reminds of nothing. Letting go of it always works.
4. **A reminder is an inbox notice** (`message_reminder`) for that person: the live alert, the push and the inbox row
   that opens the message, with nothing posted in the conversation. It comes over the alerts they turned off, since they
   chose the time. The worker tells it before letting go of it, and a notice of one time is written once, so a server
   that stops in between neither loses nor repeats it.
5. **The phone's "Remind me about this" is this one now.** An agent's `schedule_reminder` stays as it was: asked for in a
   conversation, said in that conversation.

## Consequences

- `messages` is partitioned and takes no foreign keys: deleting a message deletes its rows, and a channel's go with it.
- A person keeps at most 1,000 in a workspace, since their apps hold the whole list to say on each message that it is
  there.
- A message in an archived channel isn't listed, as it can't be opened.

## Addendum, 2026-12-24: Saved takes the inbox's filter by source

"Saved" lists only what comes from one source when the inbox's "Filter by source" is on: a conversation, threads,
people or agents, any or one, by who wrote the message and where. The server narrows the list before cutting it in pages
(`scope` in `GET …/saved-messages`, named as the notifications' own). "Tracked" isn't offered there: it follows notices,
which a saved message isn't, and coming from a tab that has it on, Saved lists everything.
