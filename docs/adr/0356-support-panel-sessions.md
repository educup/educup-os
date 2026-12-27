# 0356. Bind read-only Support panels to a single conversation

Status: accepted

Support owns conversation navigation. An external MCP App can supply a complementary view without a builder, an assistant or a model turn. The server resolves an installation for the current operator on every operation. Its version, organization, installation, connection, conversation resource, audience and revision identify a binding. Equality alone grants nothing. A separate resourceUri points to the HTML view and can be shared by many cases.

Use a dedicated abortable session and a fresh catalog. Require the configured read entry, an allowlist, app visibility, matching URI and a server-side read grant. An annotation cannot grant access. Read only one exact text/html;profile=mcp-app resource up to 1 MiB. Use projected data when the declared resource policy needs unsupported origins, permissions or a custom domain. Treat all returned HTML as untrusted. Abort on navigation, check authority after asynchronous work and never retain personalized output across cases.

Use the official AppBridge with no general MCP client or advertised write capabilities. The caller must project permitted fields before passing results and provide an isolated transport. Use a script-only opaque frame with a restrictive local page policy in browsers. Native desktop and mobile clients render only projected data and host controls. Navigation discards the session. Exercise the fixture through a real SDK transport and the browser check in the [integration guide](../support-panels.md).

A view may request a named read when the host explicitly supplies a callback. The host binds the arguments to the selected resource. The bridge rejects arguments from the view, and the engine checks the grant and catalog again on a new dedicated session. It discards results after navigation, cancellation or revocation. Writes and arbitrary tool forwarding remain disabled.

## Human decisions

The action proof stays separate from the read bridge. A DOM fixture simulates a button and an assistant. Neither has a provider writer. The server-side panelApprovals interface accepts an authenticated workspace, person, optional workspace assistant and required policy resolver. A host must obtain these independently of view and model arguments. The resolver runs inside the transaction and must verify current access to the installation, resource, connection, destination, tool, assistant and review role. Support resolves these grants against live workspace installations for review, inspection and single-use execution. The service receives a short-lived signed assertion bound to its audience and the approved action. No view has a direct writer.

Agent Hub operations bind an external agent principal, a wake and a message. Runtime approvals bind an agent, a channel and a thread. A direct human operation may have none of these. The independent panel_approvals table uses the same canonical JSON digest, locked row, guarded transition and database deadline check as Agent Hub. Its primary key combines workspace and request ID. Foreign keys scope both people and the optional assistant to the workspace. The requester and reviewer must be distinct people. The assistant cannot approve. The requester or the approving person can cancel before a claim.

The host supplies the same exact action for review and consumption. The digest covers both identities, the installation context, tool, destination, arguments and expiry. The database keeps the digest and identities without a copy of the destination or arguments. Each transition records an audit entry in the same transaction. If membership removal cascades to a decision, the original request audit prevents reuse of its ID after rejoining. Membership and policy are rechecked at approval, claim and before returning the claimed action. Late revocation consumes the claim without returning the action. A crash after a claim requires reconciliation. Never retry an uncertain effect using a new request ID.

## Integration and rollback

Migration 0576 adds the panel approval schema before the Support projection and account migration. Workspace reset erases panel_approvals. The decision schema remains independent of the Apps builder. Review the operational boundary in [ADR 0357](0357-support-desk.md).

Rollback disables panel negotiation and approval processing. Leave applied migrations and consumed decisions intact. Ordinary connector sessions and existing forum discussions remain independent.
