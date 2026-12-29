# 0362. Recheck a suggestion after a support case changes

Status: accepted. Amends [0360](0360-support-suggestions.md). [0363](0363-support-opening-workflows.md) covers conversations that receive an automated notice while waiting for staff. [0364](0364-support-conversation-controls.md) covers revalidation after a policy save.

## Context

Provider changes such as a tag can advance a case version before, during or after drafting. Hiding the previous version protects the customer, but the unique message key also prevents replacing a still-useful suggestion. A provider summary alone cannot prove that the messages in earlier pages are unchanged.

## Decision

Keep the version check at display. Only advance the same account, case, owner, policy revision and inbound message through consecutive eligible versions. Preserve the original expiry. A queued job without an answer can take the latest eligible version. A claimed job retains its unique claim. A completed answer becomes a private verification job whenever its version changes.

Bind the answer to a digest of the ordered public message text, message and author identities, case participants, routing, state, assistant and model. Store the digest alongside the local suggestion. Omit tags and the timestamp of the case update. Reauthorize and reread the provider history before restoring a suggestion. Reject changed or incomplete context. A verification job has no top-level inbound timestamp, so even an older worker cannot dispatch it to the model. A legacy answer without a digest is valid only at its original version.

## Consequences

Verification consumes provider reads and can briefly hide a suggestion. It makes no model request and consumes no reservation. Failed or uncertain model attempts are never replayed. A policy change, an ineligible intervening version or an unverifiable transcript can leave the case without a suggestion. Operators can still draft manually and must review any reply before sending.
