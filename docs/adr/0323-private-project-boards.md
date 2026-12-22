# 0323. Private GitHub project boards

This amends ADR 0315 for GitHub resources. ADR 0325 adds a way for an administrator to share a private project as tasks; what follows is about the live view and the shared snapshot. It also applies the audience rules in ADR 0283 to private project tools.

## Consent

A person may explicitly enable ongoing access. The single-use OAuth state binds this choice. Existing one-hour grants and old clients retain their original limits. Seal refresh credentials with the user token and serialize rotation under the grant row lock. A rejected refresh requires another authorization. Removing membership, revoking consent or disabling private access invalidates the grant. A background focus change preserves drafts within the current read window. Offline, revoked and expired views discard them.

## Project access

Keep a separate provider in project integrations. A snapshot holds issue identifiers, titles, repository names, URLs and status. Status options may be mapped to workspace columns. Dragging a card prepares a reviewed field edit. Native task audience rules would expose private data to administrators and downstream consumers. Only the board reader may return snapshot data. Recheck installation scope and each viewer's GitHub access by default. An administrator may instead explicitly share the selected repositories with named workspace members. Those members can see the shared snapshot without GitHub credentials. This does not give them GitHub write permission.

A one-time import takes one snapshot. Recurring imports replace the snapshot atomically after validating all pages. Reject more than forty pages instead of accepting an incomplete result. A failed refresh withholds the snapshot. Webhooks advance the next scheduled read. A revision and worker lease prevent a stale refresh from resurrecting a disconnected project. Disconnect removes the private copy.

Two-way connections use the viewer's existing confirmed write path and compare the original field before a mutation. The installation manager supplies the installation binding only. A worker never repeats a personal mutation. The native task outbox, public publishing, search, shared caches and offline queues have no access to private snapshots.

## Agents

Agent access is disabled at workspace level by default. When enabled, a personal agent acts for its owner. A shared agent requires both the owner and the requester, or the accountable routine creator. Reject runs without a verified identity. Apply the project's disabled, read-only or inherited policy. Scope the answer to verified conversation readers and carry that audience into the run. When the requester has wider access, route their own question to a DM without exposing private words to the channel run. Record actor, agent, run and operation metadata separately from private contents.
