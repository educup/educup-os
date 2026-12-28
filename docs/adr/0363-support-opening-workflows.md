# 0363. Wait for opening workflows before drafting a support reply

Status: accepted. Extends [0362](0362-support-suggestion-revalidation.md).

## Context

A provider can open a conversation, acknowledge the message and assign an operator over several updates. Generating a reply immediately can spend the one allowed model call before the greeting or assignment changes the context. An automated notice can also be the last visible message while a customer is still waiting for an operator.

## Decision

For a new conversation, make the first unpaid jobs eligible three minutes after the provider's creation time. Persist the deadline on the existing queued job and filter before locking a row. A later tag or assignment cannot restart the delay. Keep the original message key, expiry, authorization checks and spending cap. Older conversations, shared tickets, manual drafting and verification of a paid answer proceed without this delay.

Accept a trailing workflow message only when each page shows an open conversation with a waiting customer and explicitly excludes AI agent participation. Require an identified bot, a public message and a matching customer event. Reject staff replies, redacted or unattributed follow-ups, AI answers and conflicting evidence. Keep public notices in the model input and the transcript digest. The assistant addresses the customer's request. Changes to the participants, routing or public messages still invalidate a paid answer.

## Consequences

The first suggestion can arrive later than the conversation. Operators can work immediately. A delayed job that loses eligibility makes no model call. Existing workers can discard an unfamiliar queued shape during rollback. Operators retain manual drafting and must review any outbound reply.
