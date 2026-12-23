# 0332. What a list says of a thread's replies is kept, by the database

- Status: Accepted
- Date: 2026-12-23
- Code: `packages/db/src/schema/chat.ts` (`threadActivity`), migrations 0502 (the table, `thread_reply_mark` and the triggers) and 0503 (the fill); `packages/engine/src/thread-activity.ts` (`threadActivityDrift`); tests `packages/engine/test/thread-activity.test.ts`

## Context

Threads are implicit (ADR 0029): messages with a `thread_id`. A list of them ordered by their last reply had to find every thread of a channel, each one's last reply, and then count every reply of those on the page and gather who wrote them. That grows with the threads there are, not with the page.

About ninety places in the engine change a message. A deploy migrates while the version before still posts, and a rollback runs that version on the migrated database.

## Decision

1. **`thread_activity` has one row for each thread** with a reply people see, or a state of its own (`threads`): how many replies, the last one and when, who wrote them. No words. A page of threads is a walk of its index on `(channel_id, last_at, root_message_id)`.
2. **Triggers on `messages` and `threads` write it**, in the transaction of the change, whoever makes it. No code of ours inserts or updates it.
3. **A reply counts by the rules every other read has.** `thread_reply_mark` is `quietNoticeSql` and `repliesCountSql` in the database: a quiet notice or a sticker after its reply counts for nothing, the messages of one question or hand-off count once. A test compares them. A new notice nobody hears of is a migration that replaces the function and counts its threads again.
4. **A new reply is added to the row. Anything else counts the thread again**, once per transaction.
5. **The triggers run as the transaction commits**, so a row is held for that moment alone and not for the rest of a long transaction.
6. **The fill holds no transaction**, so the version still serving goes on posting. A thread it posts in meanwhile makes its own row, whole.

What a reader may see is still asked at each read, from the channel, the root and the reply themselves. The row decides only which threads come first and how many replies they say.

## Consequences

- `threadActivityDrift` compares every row with its replies, for tests and for looking into a list that looks wrong.
- Two transactions that each write in the same two threads can meet at their commits in the opposite order, and PostgreSQL then ends one of them. One that writes in a single thread, as a person's message does, never is part of that. The engine's jobs that write in several are tried again.
- A long work's updates count with the hand-off it had when they were written. If that hand-off's row is deleted later, the count stays as it was until the thread is counted again.
