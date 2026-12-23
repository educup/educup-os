# 0329. The plans of repeated reads are kept

This adds to ADR 0005 (PostgreSQL is the only required dependency) how the server sends it what it reads most.

## Context

Drizzle sends every statement unnamed, and PostgreSQL plans an unnamed statement from scratch on every call. Most of what the apps read is a long statement full of permission checks over few rows. On a workspace of 12,000 messages, planning was 95% of the database's time over the reads the web app makes: the threads list took 22 ms to plan and 4 to run, the channel list 10 and 2. An index can't help there, and a shorter statement only a little.

A named statement keeps its plan, but with its connection alone. PostgreSQL also plans it for its values five times before it weighs a general plan. On a pool of 20 connections that is a hundred plannings before a read is cheap, again each time a connection is replaced (within the hour), and every plan held 20 times in memory.

## Decision

Four of the pool's connections (`LANE_CONNECTIONS`, out of `DATABASE_POOL_MAX`, never on top of it) are for reads whose plan is kept (`packages/db/src/kept-plans.ts`). Everything else goes through the pool as before.

- **What is kept.** A read this process sent three times lately, by its exact text: `select` or `with`, nothing written, no lock, no session setting. At most 300 at once, chosen again every hour. No query says so itself.
- **Where it goes.** To the connection that ran it most, where its plan is. If the reads before it would take over 100 ms (25 at first: see the last addendum), to another of the four, and then to the pool, planned as before. So no read waits long, and one that turns out slow (over 100 ms on average) stops being kept, as its plan isn't what it waits for.
- **Which plan.** PostgreSQL's own choice (`plan_cache_mode` stays `auto`): the general plan only where it doesn't cost more than the ones made for the values. A changed table or new statistics plan it again.
- **Transactions** keep their own connection.

## Consequences

A plan takes 20 KB to 1 MB of its connection's memory. The four together held 20 to 40 MB on that workspace.

A pool under 10 connections has no such connections, and neither does the built-in database (native mode), which plans every call as before. A connection pooler in transaction mode has to support named statements (PgBouncer 1.21 and later, with `max_prepared_statements`); `?prepare=false` in `DATABASE_URL` turns this off.

A statement with a list written out (`in ($1, $2, …)`) is another statement for each length. One read often is worth writing as `= any($1)`.

## Addendum: writes

A person's message was one statement of 95,000 characters and 584 values (`insertMessageWithRuns`). Planned on every call it took 43 to 66 ms; with its plan kept, 6 to 7. PostgreSQL chooses the general plan for it by itself, from its sixth run on a connection.

Most of that text was permission checks inside branches switched off by a value the server already had (no thread, nobody named, an agent's reply that starts no run). PostgreSQL plans such a branch whole before it finds its switch off. The statement now leaves out the branches that can't have a row for this message, and asks once what it asked again for every agent. A message that names nobody and an agent's reply are 15,000 characters, one that names an agent 31,000: 5 to 12 ms planned, 2 to 3 with the plan kept. Only what can't change meanwhile leaves a branch out (the message itself, its channel's kind, the server's settings, the runs read just before it), never a row another statement may write.

Two more of the pool's connections (`WRITE_LANE_CONNECTIONS`, from a pool of 16) keep the plans of repeated writes. A write differs from a read in one thing: it may wait for a lock.

- **What is kept.** A write that stands alone, sent three times lately, from 1,500 characters: a shorter one plans in next to nothing. Never one that leaves something on its session (a setting, a lock held past the statement). A transaction's statements stay on the transaction's connection, planned as before: kept there, each plan would be held by every connection of the pool.
- **One at a time.** A connection has one write at once, and the next waits in the server's memory, not behind it on the connection, where nothing could take it back. When no kept write ends for 50 ms, whatever waits goes to the pool. So a write held up by a lock holds up no other, and a transaction that waits for a write can't be what that write waits for.
- **Memory.** A plan takes 110 to 160 bytes per character of its statement: 2.4 to 4.5 MB for a message's, on each connection that keeps it (12 before it got shorter). The kept writes' text is 250,000 characters at most, which bounds each of the two connections at about 40 MB.

## Addendum: many people opening conversations at once

Measured with people opening different conversations, 1, 10 and 50 at the same moment, the server and PostgreSQL sharing two cores, on the busy workspace with a run, its usage and its receipts behind each agent's message.

- **Lists as one value.** Most of what a page of messages reads is for a list of ids, written `in ($1, $2, …)`: a page with 37 agents' messages and one with 38 sent different statements, so in real use hardly any was kept. Each was planned again and took two round trips, since a statement seen for the first time asks for its values' types before it sends them. `isOneOf` and `sharesOneOf` (`packages/db/src/one-of.ts`) send the list as one value, and the text is the same for any page.
- **100 ms of wait, not 25.** The lanes fill only when many ask at once, which is when the processor is what everyone waits for. A read sent to the pool then is planned there, on that same processor: with 50 people opening at once, half of the database's work was planning the channel check again and again (10,000 characters). Waiting up to 100 ms for a lane halved the database's processor time and shortened everyone's wait. At 400 ms the slowest answers got longer.
- **A stuck lane.** With a longer wait allowed, a lane whose current read has run for 50 ms gets no more until it ends.
- **One write for what is asked together.** postgres.js sends what one turn asks of a connection in one write, but from 1 KB on it writes at once, which a list of a hundred ids passes. Each write is a system call, and they were the largest single cost of the server's processor time there (14%). `patches/postgres@3.4.9.patch` gathers up to 64 KB; `packages/db/test/one-write.test.ts` fails when an update leaves it out.

Together, per opening: with 50 at once, half the wait (308 to 149 ms at the median), the server's processor time from 6.3 to 3.6 ms and the database's from 9.5 to 3.0; with one person alone, from 17.6 to 14 ms.

## Addendum: one trip for a statement that isn't kept

A turn of an agent is a few hundred short statements, one after another, most of them in transactions or too short to keep. The database worked 10 of the 49 ms between a model's last word and its message on the screens; the rest was trips. postgres.js makes two for each statement with values that its connection hasn't kept: it asks for the values' types, waits, and only then sends them.

The answer is used to write each value. With Drizzle's serializers, text and JSON go as they are, and a number, a boolean and a null are written the same whatever the type, so for those the question changes nothing. `sendsPlainValues` (`packages/db/src/client.ts`) marks our own client, and the patch then sends such a statement whole. A statement with a date or an array still asks. The databases people connect (ADR 0039) go through a client of their own, unmarked, whose serializers are not Drizzle's. The next statement still waits for one that isn't kept, as before: it never queues on a connection behind one that may be waiting for a lock.

Measured with five agents at work at once and 20 people connected, in pairs: from the last word to the message at the last person, 99 to 60 ms and 150 to 82; the server's processor time per run 181 to 146 ms and the database's 195 to 158.

Two more things made a turn's statements fewer, 548 to 417 for a run with four calls:

- **A called tool's own sources.** The list of an agent's tools was built whole twice at each step, for the model and again to find the one it called: 23 statements each time. A source that asks the database before it lists its tools now says which names they can have (`ToolSource.mayList`), and a call lists only the ones its tool can come from. A name none of them has, a directory's or a stored action still takes them all. A source that lists a name it said it never does is asked about every name from then on, and `personal-tool-policy.test.ts` fails. What several sources ask alike for one list (the settings, the mission, the channel, who is behind the run) is asked once, for that list alone (`onceInRead`).
- **The transcript stays where it is.** Counting a turn read the whole run back, its transcript included, tens of KB each time. The executor holds that transcript itself; it now takes the row without it, and the small keys others may write meanwhile from their copy (`withOwnTranscript`).

## Addendum: a long rule is asked only where it applies

The channel check (`requireChannelAccess`) was one statement of 11,000 characters, and four fifths of it were two rules for conversations no person is a member of: a task's, read by whoever sees the task, and a live file's, read by whoever reads the file. A condition in front of each kept it from running for any other channel, but PostgreSQL plans a branch before it finds its condition false. The check now reads the channel first and asks the one rule its kind needs after it (`readsByWhatItStandsFor`), and so does the one that says whether a person reads where a file lives. An ordinary channel and a direct conversation ask one short statement; a task's or a file's conversation asks two, and its rule is still read again every time.
