# 0369. Review provider changes from a permitted case

Status: accepted. Extends [0356](0356-support-panel-sessions.md) and [0366](0366-support-operations.md).

## Context

A conversation belongs to a queue, but removing its content, archiving a customer, merging identities or changing a ticket field can affect other queues and future cases. An operator can see the same case as a supervisor without having authority to make those changes. Intercom can also change between opening a form and confirming it.

## Decision

Use the existing Support connection, case policy and operation ledger. Keep the individual conversation limit in force when enabled. Require the current supervisor profile, the exact management right and its underlying grants. Creating or editing an operator with standard supervisor defaults confers no new management rights. Readers, old profiles, agents and dashboard viewers gain no new write path from this feature.

Start from an authorized case. Before returning a preview and again before writing, verify the current case, actor, provider identity, installation, destination and effect. Bind the short-lived confirmation to the reviewed action and provider state. A changed target invalidates the review. Show the operator an explicit warning and the affected records. Ask for the identifier again before deleting a contact or company. Reject bulk submission of these actions. Require a separate confirmation for each change, including linking a new company.

Resolve a merge destination through a permitted conversation and use the provider's impact preview. Restrict restoration to a linked contact with a confirmed archive receipt for this case. Treat an uncertain write as unresolved until the operator has checked Intercom. Redaction targets one eligible source or part. Refresh the retained projection and invalidate affected search data. An earlier export or delivered message can remain outside the service.

Load profile activity on demand. Check the relationship between the case, contact, company and note on the server. A separate opt-in permission covers deletion. Re-read the note and bind the original text to the review so a different note cannot be removed with a stale confirmation.

Preserve message boundaries. Render supported text ranges from the reviewed draft instead of accepting raw markup. Existing replies keep their provider participants. Reusing public text starts a separate email with a new subject and recipient selection. A human reply can supply an optional tone example for AI inside the same case. Revalidate the example on the server. Keep internal notes, bot output and other cases out of that selection.

Apply queue authorization to remote history and restrict live metrics to a permitted provider team. Keep remote history separate from the local retention window and read markers. Calculate local trends and ratings from the same visible set as the headline measurements. Treat missing provider access as unavailable and preserve the local report. Avoid importing an unrestricted reporting export to simulate these counts.

## Consequences

Some operations remain in Intercom. A text copy has no original routing, thread or attachments. Block is distinct from spam. An inbox with limited permissions can omit actions even when the provider offers them. The [operator guide](../support-inbox.md#provider-support-matrix) lists the differences and the recovery path. Disabling a right stops new operations and retains prior receipts. It cannot reverse a completed provider change.
