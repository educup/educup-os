# 0316. Bind read-only Support panels to a single conversation

Status: proposed

Support owns conversation navigation. An external MCP App can supply a complementary view without a builder, an assistant or a model turn. The server resolves an installation for the current operator on every operation. Its version, organization, installation, connection, conversation resource, audience and revision identify a binding. Equality alone grants nothing. A separate resourceUri points to the HTML view and can be shared by many cases.

Use a dedicated abortable session and a fresh catalog. Require the configured read entry, an allowlist, app visibility, matching URI and a server-side read grant. An annotation cannot grant access. Read only one exact text/html;profile=mcp-app resource up to 1 MiB. Reject additional UI policy metadata until the renderer can enforce it. Treat all returned HTML as untrusted. Abort on navigation, check authority after asynchronous work and never retain personalized output across cases.

Use the official AppBridge with no general MCP client or advertised write capabilities. The caller must project permitted fields before passing results and provide an isolated transport. Keep rendering disabled until browser, desktop and mobile isolation, navigation and lifecycle tests pass. The protocol tests exercise messages in memory only. They do not authorize serving HTML from the workspace origin.

A view may request a named read when the host explicitly supplies a callback. The host binds the arguments to the selected resource. The bridge rejects arguments from the view, and the engine checks the grant and catalog again on a new dedicated session. It discards results after navigation, cancellation or revocation. Writes and arbitrary tool forwarding remain disabled.

The action proof is separate from the read bridge. Its simulated authority consumes an exact single-use approval for a server-selected operator, optional assistant, installation, tool, destination, payload and deadline. It rechecks the grant after claiming and never retries an ambiguous outcome. The test uses a DOM button and an in-memory approval store. There is no production approval store adapter, writer or model invocation in this proof.

Rollback removes panel negotiation and leaves ordinary connector sessions and existing forum discussions intact. No data migration is required.
