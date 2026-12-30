# 0357. Separate provider state, local collaboration and customer delivery

Status: accepted

## Context

A shared team needs to triage several Intercom accounts, including cases handled entirely by automation. Changing the visibility of a forum or renaming a channel cannot confer customer access. A user must be able to finish support work without an assistant or a panel.

## Decision

Keep the account, object kind and provider ID together throughout the local projection. Only the enabled installation can synchronize. Index a bounded authorized window, fetch current detail when needed, and reconcile missed updates, deletion and access changes. Signed webhooks enqueue receipts. A job reloads the provider object before committing state and emitting versioned invalidations. Support grants are explicit. Current membership, optional role restrictions, account policy, case visibility and changes to the subject are checked on the server.

Keep reply, provider note and local team chat separate from the first keystroke. Render an exact preview before any provider write. Bind confirmations to the authenticated person and installation, author, action, destination and case version. Store a stable operation identity, distinguish unknown delivery from rejection and require reconciliation after an interrupted send. Bulk actions have one result per case. Assistant suggestions enter the same manual review path. Panel operations additionally require an independent reviewer under [ADR 0356](0356-support-panel-sessions.md).

Personal data leaves the workspace only through configured integrations and explicit features. Details, alerts and panel subjects each have a separate projection. A private escalation is an intentional copy of reviewed text. Only the managed forum link participates in automatic close and reopen. Links to existing resources retain the destination's own permissions.

### Addendum of 2026-12-30. Intercom activity

Project recorded changes only when reading visible events for an authorized operator. Keep historical field values out of stored summaries, version hashes, search, transcripts and assistant inputs. Use known event shapes and bounded values. Leave an incomplete event incomplete when the provider omits its values. Do not reconstruct it from the current state of a field.

Intercom can return the ticket transition on a ticket and the tag changes on its conversation. Only look up a missing transition or tag change when the operator expands the activity and a linked counterpart exists. Recheck the target's case access and version independently, return only the relevant changes, then match the event identifier, kind and timestamp. A failed lookup leaves the original case readable. Reading the counterpart this way leaves the operator's read state unchanged.

## Consequences

The projection may lag behind the provider. Surface freshness and support a manual refresh. Keep provider-only actions in Intercom when the API, plan or account lacks the capability. Use synthetic exercises first and check actual sender identity in the target sandbox. A generic integration does not authorize importing production history.

Migrations 0577 and 0578 add the support projection and operational tables. They follow the independently usable panel decision migration 0576. See [setup, matrix, limits and rollback](../support-inbox.md) and the [MCP Apps guide](../support-panels.md).
