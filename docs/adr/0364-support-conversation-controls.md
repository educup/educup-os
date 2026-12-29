# 0364. Limit provider changes and preserve reviewed draft spending

Status: accepted. Amends [0357](0357-support-desk.md), [0360](0360-support-suggestions.md) and [0362](0362-support-suggestion-revalidation.md).

## Context

An inbox can need more automated suggestions and reviewed customer replies while operators still need read access to tickets. Triage includes tags and a ticket grant also permits ticket changes when writes are enabled. Resetting all suggestions on every policy save loses already paid answers.

## Decision

Offer an optional restriction in the existing installation preview. Restrict provider operations to replies, internal notes, assignment, snoozing, reopening and closing on one conversation. Apply this check on the server before review and again on execution. Keep sender checks, grants, version checks, operator confirmation and the delivery receipt. In this mode a panel action requires its own explicit grant. Existing installations keep their current behavior until a manager opts in.

Keep the daily count and monthly spending ledger shared by the whole workspace. A connection can stop at 60 or 300 UTC daily attempts, defaulting to 60. Lock the workspace meter and check the current installation revision when reserving the cost. An increase changes neither previous usage nor the monthly USD 5 budget.

When a policy changes only the threshold or sending permissions, keep eligible queued work and recheck completed suggestions against the live conversation and assistant before display. Preserve the original expiry and inbound key. A tag update can advance a retained job even when the message predates the latest policy save. Never start a new job for such a message. Drop active claims and keep their keys to prevent a second payment. Other changes to the assistant's scope, disabling the connection or withdrawing consent clear the suggestions.

## Consequences

Operators may briefly see fewer suggestions while the worker checks the provider. Verification consumes no model budget. A connection with a higher threshold can exhaust the shared budget sooner. Older clients may still offer an unavailable operation, which the server rejects. Older servers use a strict settings schema, so reset the optional settings and disable writes before a downgrade.
