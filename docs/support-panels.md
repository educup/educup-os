# Add a support panel

An MCP App supplies a view and tools. The workspace decides where the view belongs, who can open it, which arguments identify the customer and who can request or approve actions. Opening a read is independent of an AI session. Start with the [MCP Apps specification and examples](https://modelcontextprotocol.io/extensions/apps/overview).

## Try it locally

From a checkout with locked dependencies installed, run these commands one at a time.

```sh
(cd packages/engine && bun test test/mcp-panels.test.ts)
(cd packages/client && bun test test/panel-bridge.test.ts)
(cd packages/engine && bun test test/support-panels.test.ts)
bun scripts/support-panel-check.ts
```

The last check uses the project's Chromium test harness and a temporary profile. Use `CHROME_BIN` to select the installed browser. The [sample](../packages/engine/scripts/support-panel.fixture.ts) is also a standalone stdio server. Launch it with `bun packages/engine/scripts/support-panel.fixture.ts` from a local MCP client. It expects the fictitious external ID `sample-42` and keeps its simulated counter in memory. It has no account dependency. It demonstrates the wire contract. Workspace placements use a registered HTTPS service.

## Provider contract

1. Return a read tool in `tools/list` with a declared input schema, the read-only annotation, a valid resource URI and an app audience. Give the model audience only to operations that should be discoverable by agents. The host still evaluates tool and credential grants. A read-only annotation describes intent and grants no permission.
2. Serve the requested URI in `resources/read` as one UTF-8 HTML text resource with MIME type `text/html;profile=mcp-app`. A view can be unlisted. Keep the HTML self-contained and within 1 MiB. Bundle scripts and styles. Describe required permissions honestly. Unsupported network, custom origin or device requirements fall back to projected values in the host. Transport, binding or access failures stop the read.
3. Implement the standard initialization handshake. Receive tool input and result, respond to host context changes and report size. Render returned values as text. The example supports English, Spanish and Portuguese and follows the host theme. The bridge only accepts authorized named reads with an empty argument object. The server builds arguments for the active case. Do not place a credential, access grant, arbitrary link target or sensitive result inside a URL.
4. Return a flat `structuredContent` object. Project only explicitly chosen fields. Leave free-form text off unless the account owner has approved its content. A standard text-only connector remains a normal MCP tool. A tool visible only to the app does not enter the model's tool list.

Example tool metadata, usable in any language, with no workspace-specific keys follows.

```json
{
  "name": "receipt_summary",
  "inputSchema": {
    "type": "object",
    "properties": { "external_id": { "type": "string" } },
    "required": ["external_id"]
  },
  "annotations": { "readOnlyHint": true },
  "_meta": {
    "ui": {
      "resourceUri": "ui://sample/receipts/summary.html",
      "visibility": ["app", "model"]
    }
  }
}
```

For the app-only read, use `receipt_detail` and the visibility list `["app"]`. The sample returns `{"structuredContent":{"receipt":"R-42"},"content":[]}` for the summary. Keep the receipt value out of the resource HTML.

## Install in a workspace

1. Connect an active custom HTTPS server as a workspace service. Use a test workspace and synthetic records. A personal connection cannot be used as a shared service. Verify its audience, credential and enabled tools in connector settings.
2. In Support settings, select the Intercom account and available service. Discover the entry, select the tools, bind `external_id` to the external contact identifier and allow the field `receipt`. Enable contact lookup and the external ID field for this test. A missing or ambiguous customer identity must be resolved at the source. Other possible bindings are a conversation, ticket, contact or approved email.
3. Choose operator roles for reads and requests. Each operator with panel access can be explicitly allowed or denied reviewed actions independently of the Intercom write switch. Legacy mappings without that override follow the previous write switch until configured. Example mappings can give Readers the summary, Responders the additional detail and Approvers permission to review a copy request. A blank reviewer list cannot enable a reviewed operation. Verify the effective permissions with each identity and a user outside the pilot. Assign the panel to the allowed list for that account and grant operators panel access.
4. Set the sidebar order, maximum height, expanded state and manual or on-open loading. Manual panels and panels configured to start collapsed wait for the operator to expand the named section. An expanded on-open panel starts its approved read when the case details are displayed. Quickly switching cases cancels the previous read. Tool signatures, placement revision, account, resource and current case must still agree on each use. Reinspect and save after a catalog or endpoint change.
5. For effects configure `MCP_CALLER_IDENTITY` on the server for the service's exact HTTPS host. Provision the corresponding verifier on that service through its secret manager. Keep it out of the view. Check the issuer, intended host, expiry, caller, workspace, operation and resource against service policy before doing work. The `chat.agentes/caller` call metadata contains a short-lived assertion. All signed calls include the digest of the canonical arguments in `request`. For approved actions the assertion additionally binds the decision, reviewer and optional assistant. Check the digest, reject replay and enforce live permission for both people at the service. Enforce operation idempotency at the provider using the approval ID. A signed identity is not evidence of entitlement on the provider.

### Decision lifecycle

For a tool that allows recommendations, choose **Ask AI if this would help** next to the operation. Check its name, optionally add a question and choose whether to include the conversation. **Ask AI** gets a recommendation. It creates no request and performs no operation. If the assistant recommends proceeding, **Review request** opens the human review step. You can dismiss the advice at any time.

A host button or authorized assistant proposal opens the same review flow. Inspect the actual tool, target and arguments, then request a decision. A distinct authorized person must review it. Cancellation, changed bindings, expired decisions and role removal invalidate the operation. New arguments require a new review. The browser cannot independently approve, edit the subject or invoke a write through the bridge.

Review history distinguishes the initiating human and optional assistant, the reviewer, the claim and the result. A claim is single-use. A remote operation can succeed before its acknowledgment is lost. Reconcile the effect against the service before attempting another request. A new request ID must never be used to evade an uncertain outcome.

### Rendering and recovery

The panel title is the expand control. Refresh reads the same case again. For a panel that requires a contact, first link a single contact in Intercom. An authorized read can display the approved fields without starting an AI session. Actions that need approval stay separate from that read. A panel with at least six projected fields offers a local search over their labels and values. Other approved read tools appear as optional lookups. Each runs on demand, keeps its own result apart from the main view and uses the same contact restrictions. Closing the panel or switching cases clears the lookup.

Browser views live in a fresh opaque, script-only frame with a restrictive page policy. A view that cannot initialize yields the text fallback. Approved structured data is available outside the frame. In native desktop and mobile clients the renderer is deliberately limited to approved values and host controls. No arbitrary HTML receives native APIs. Switch cases and accounts during a slow read to confirm the previous view cannot return data to the new one.

For a missing panel, check the installation, active service, configured URI, enabled connector tools, personal access, role conditions and contact field scope. For a failed read, recheck the live catalog and resource MIME type. For disabled effects, verify the write gate, signed caller configuration and independent reviewer role. Remove the panel from the installation or revoke the tool grant to stop new access. Leave consumed decision history intact during rollback.
