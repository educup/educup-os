# 0360. Keep automatic suggestions separate from operator drafts

Status: accepted. [0362](0362-support-suggestion-revalidation.md) amends how a suggestion is verified after a case update. [0364](0364-support-conversation-controls.md) covers daily thresholds and changes to sending permissions.

## Context

An inbound message may be discovered by polling, a webhook or a reconciliation read. They can arrive in any order. A reply drafted on behalf of the team must never replace a private draft, reach the customer on its own or include private notes.

## Decision

A manager who can use the selected workspace assistant and read the queue opts in using their own support mapping. After the initial import, a fresh customer message may enqueue one local suggestion per account, case, owner and provider message time. Reauthorize against the current policy and case version at execution and display. Discard results after a change to the case or policy. Two customer messages with the same provider second may result in a skipped suggestion. Accuracy and duplicate suppression take precedence over coverage.

Use the model gateway without tools. Only visible message text enters the prompt. Stop on a clipped history, a reply by staff, an unavailable assistant or an unsupported price. Reserve a bounded estimate under a workspace lock and also apply the ordinary gateway limits. Settle successful calls against recorded usage. Leave the reservation charged if the outcome is unknown. Migration 0587 stores only daily workspace totals separately from expiring suggestions.

## Consequences

A crash after claim can skip a suggestion. A fresh inbound message can start a new one. Manual drafting remains available. The assistant never calls the delivery path. An operator can preview a suggestion, explicitly replace their own draft and then use the ordinary provider review flow.
