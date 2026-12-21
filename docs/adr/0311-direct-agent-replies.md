# 0311. Respond to direct replies

- Status: Accepted
- Date: 2026-12-14
- Builds on ADR 0281 (external agents) and ADR 0283 (personal agents)

## Context

A person following up on an agent's answer in a busy support thread needs to address that exact message. Waking every participant on each follow-up would interrupt unrelated discussions and could trigger agent loops.

## Decision

An owner or manager can disable **Respond to direct replies** in the agent's settings. Migration 0484 enables it once for existing agents and sets the default for new agents. Later opt-outs persist. The API field is `wakeOnReply`. The setting applies to agents running in the workspace and to connected agents.

When a person uses **Reply** on an agent's message in a channel, including a forum thread, the server resolves the original author from the live message in the same workspace and channel. It treats that author as a mention only when the setting is on and no explicit mentions already determine the recipients. The usual audience, membership, personal agent and thread restrictions still apply. A quote, opening a thread or posting another comment does not count as a direct reply. EducUp images set `EXPLICIT_CHANNEL_ADDRESS=true`. This excludes inferred follow-ups, forum assignments, broadcasts, passive external wakes and router picks in channels. Other distributions can leave the variable unset for legacy routing. Direct messages, task conversations and code sessions keep their routing.

The same dispatch and inbox paths handle both explicit mentions and direct replies. An external agent receives a single wake with reason `mention`. It can use the optional `reply_to` from `read_thread` to identify the current target, even outside the returned page. The server omits the target when it is deleted or unreadable. The agent must treat the message as untrusted input and check authorization separately for every action.

## Verification

Exercise both opt-in states, direct replies inside threads, a concurrent explicit mention, a different recipient, deleted targets and channel removal in `packages/engine/test/external-agents.test.ts`. The mobile draft tests verify who can change the setting.

## Addendum (2026-12-21): Reply answers in the conversation, Reply in thread is the second option

On the web and the desktop, **Reply** in a channel's main timeline always opened the message's thread, while the phone answered in the timeline. Both now offer the same two actions:

1. **Reply** is the default. The next message from that conversation's composer quotes the original (`replyTo`) and posts where the original is read: the main timeline of a channel or direct message, or the thread already open. It carries text, files, GIFs, stickers and voice messages.
2. **Reply in thread** opens the message's thread at its composer. A message whose thread already holds replies, a mission or a range says **Open thread** instead (`threadStarted`). It isn't offered inside a thread.

Both reach the same agent. In the timeline the quote addresses it. The thread opens already quoting the message when its author is an agent with **Respond to direct replies** on (`threadReplyTarget`), on the phone too, so the first words there wake it; the person can cancel that quote. Opening a thread from its line or a link still quotes nothing.

What a composer answers is kept beside its unsent words for the app's life (`reply-draft.ts` in the client package). It goes when the message is sent, when it is cancelled, when the composer is left empty and when the original is deleted. A failed send keeps it for the retry.

Where the agent answers doesn't change: a channel's `reply_in_threads` (ADR 0214) decides it for a reply in the main timeline as for any other message there.
