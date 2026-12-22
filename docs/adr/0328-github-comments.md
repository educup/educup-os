# 0328. A task's conversation and its issue's comments

This amends ADR 0325, which left comments where they are written, and ADR 0145 on what a task's conversation holds.

## Context

A task shared from a GitHub project (ADR 0325) has a conversation here and its issue has comments there. What a client or a colleague wrote on GitHub was one link away from the people working on the task, and an answer had to be written twice. The conversation here is also where people talk to agents and to each other, and most of that must never reach GitHub.

## 1. From GitHub, all of it

Every comment of a followed issue is a message of its task's conversation. A person matched with their account (ADR 0325) is its author. Anyone else shows as GitHub, with their login. The message links to the comment.

It is text from outside (ADR 0250): it is marked `readOutside`, its origin is `surface` or `integration`, and it teaches and grants nothing. It starts no agent, answers no question of one and is routed to none, even when it names one. An agent reads it when somebody here asks it something.

What an issue already had when it was first read is history. It comes in at the time it was written, unread for nobody, and tells nobody. Later ones notify as any reply does, except a bot's. Someone GitHub names by their login is mentioned here by their handle.

An edit there changes the message. A comment deleted there takes its message with it. A message deleted here leaves the comment alone and doesn't come back. A comment is edited where it was written.

## 2. To GitHub, only what its author chooses

The composer of the conversation has a switch, "Also on GitHub". It is off for every message until it is turned on, and off again after sending. Only a person's own message can go, from the web or the phone: never an agent's, a voice message, a GIF, or anything of a confidential conversation (ADR 0190).

The server's app posts it, headed with who wrote it. Someone matched is mentioned by their login. Any other `@name` is written so it calls nobody, since that login may be a stranger's. A task's `#number` becomes its issue's address. Files stay here and only their names go. What the message answers isn't quoted.

A public repository says so beside the switch, and the server refuses a message that doesn't confirm it (`issue.board_public`). Only the people the project is shared with, and administrators, can send one.

Edited or deleted here, the comment follows. Deleted on GitHub, the message stays here and stops saying it is there.

## 3. Once

`task_external_comments` ties a message to its comment. The row is written with the message, in one transaction, and a pass sends it seconds later. The comment ends with a hidden mark that names the message. When GitHub's answer never came, the next pass looks for that mark before it asks again, so a message is never two comments. One that GitHub refuses eight times says so on the message.

## 4. Passes

A card is read with how many comments its issue has and when the last twenty changed (`task_external_links.comments`). Comments are read, up to the newest hundred, only when that differs from the last time. GitHub's webhook for comments starts a pass, so one usually arrives within seconds.

## Consequences

- A finished task's comments stop coming in when its card is no longer read (ADR 0325 §6). What is sent from it still goes.
- An edit to a comment older than the last twenty is noticed with the next change to a newer one.
- Reactions, reviews and the comments of pull requests stay on GitHub.

Code: `packages/engine/src/task-comments.ts` (what the chat asks), `team-board-comments.ts` (the pass), `packages/client/src/lib/github-comment.ts`, web `GithubCommentSwitch` and `GithubCommentTag` in `ChatNotices.tsx`, phone `features/chat/GithubComment.tsx`.
