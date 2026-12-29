# 0365. Reuse recent support queues and conversations in memory

Status: accepted. Amends [0357](0357-support-desk.md).

## Context

An operator often switches between cases while waiting for a teammate. Entering the same conversation used to resolve its identifier again, load every page from scratch and reload the queue to acknowledge a read. Formatting timestamps and rendering unrelated messages on every keystroke also made a long history slow to type in.

## Decision

Use the shared query client on web, desktop and mobile. Scope queues to the workspace, operator, provider installation, provider app, configuration revision, effective policy and exact filters. Scope histories to the same access plus the case ID and version. Resolve direct links and browser history against the server. Row clicks already carry the target. Read collaboration independently of the provider history and require authorization on both routes.

Reuse fresh queues and histories for 15 seconds. Refresh older data in place, expire inactive entries after 45 seconds and keep at most 12 inactive views per access scope when opening another view. Keep support results out of the launch snapshot. Fetch the account directory on entry. Contacts, private panels, approvals and collaboration have no reuse window. A hidden inspector waits for its first visible layout before requesting contact data.

Clear inactive views on membership and support changes. Reconcile the remaining scopes against the current directory. Hide a rejected case immediately and discard its cached history on exit. A transient refresh failure can keep the current case and draft visible, with a warning and provider submission disabled. A changed version requires a fresh conversation and a new review. A successful read acknowledgment updates only matching unread rows and preserves the queue's original freshness timestamp.

## Consequences

The first visit displays the list and message placeholders independently. Recently read cases can reopen without waiting for another provider request. Presence and chat events refresh collaboration alone. Manual refresh clears inactive entries. Active requests still enforce all provider and workspace permissions. No support data is written to disk by the view cache.

Exercise slow responses, account changes, denied reads, version changes, navigation, typing and snapshot exclusion with synthetic cases in the web, mobile and shared client tests. The Support stories also check alignment across queue, conversation and permission controls.
