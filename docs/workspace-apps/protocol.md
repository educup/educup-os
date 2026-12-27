# Workspace Apps protocol version 1

Clients can use Streamable HTTP and JSON Schema directly. The server publishes [the project manifest schema](manifest.schema.json) and [the runtime and event OpenAPI description](openapi.json). Regenerate the files from their validators with `bun packages/engine/scripts/studio-contracts.ts`. The manifest validator also checks safe paths, links between files, permission combinations, schedules and schema compatibility. A schema-valid document may still be rejected at review.

## Which credential goes where

| Resource on the workspace HTTPS origin | Allowed work | Credentials |
| --- | --- | --- |
| `/mcp` | Workspace tools | Normal workspace OAuth grant |
| `/mcp/apps` | Development and release requests | OAuth for this resource or a development key starting with `std_` |
| `/mcp/apps/{appId}` | Enabled business operations of one release | OAuth for that exact resource or a business key starting with `stb_` |
| `/api/apps/run/{orgId}/{appId}/` | Approved runtime origin and app session | One-time launch exchange, then the resulting short-lived app handle |

Treat a 401 and its `WWW-Authenticate` challenge as a request to discover protected-resource metadata via `resource_metadata`. Use the advertised authorization server, Authorization Code with PKCE, the exact resource URL throughout, and the minimum `read` or `write` scopes. A single OAuth client registration can have multiple separately authorized resources. Do not change the requested resource during refresh. Never forward a workspace bearer token to an app host.

A development key is personal. Give it the smallest useful set from `source`, `edit`, `review`, `publish` and `create`. Omit creation for a project-specific key. A business key is bound to one app. Its possible permissions are `run`, `records`, `team` and `decide`. A service key also needs token management authority at creation. A name and expiry of 1–90 days are required. Store the value when shown, replace clients before revoking the old key and record the owner. Release policies, live membership, tool configuration, roles, creator authority, environment and object ownership still apply.

## A client without an SDK

POST JSON-RPC to the resource. Send `Authorization: Bearer …`, `Content-Type: application/json` and `Accept: application/json, text/event-stream`. Perform the normal MCP initialization and send the selected `MCP-Protocol-Version` header for subsequent requests. The current server uses stateless HTTP. Keep durable IDs for drafts, jobs, releases and decisions independently of the transport. Here is a sequence of separate requests for a leave app.

```jsonl
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"leave-client","version":"1.0.0"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_requests","arguments":{}}}
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"request_leave","arguments":{"title":"Example time off","days":1,"requestKey":"client-v1-85706f9b"}}}
```

Read each advertised schema and description before invocation. Check HTTP status, JSON-RPC error and `result.isError` in that order. Successful tools return `structuredContent` plus a JSON text fallback. A read yields a result. A pending business write yields `status: "approval"` and a `receiptId`. Direct the requester to the host approval surface. Only after the required decision can the mutation commit. A submitted leave record then has its own business lifecycle, including a separate manager decision. A service cannot confirm its own pending write by calling another tool.

A write retry uses the original `requestKey`, input, identity, operation and release. One key covers one logical request. A changed payload requires a new deliberate request. Never retry by generating a fresh key after a timeout. Reopen Activity or inspect the pending decision, then retry the original request. A revoked key, changed publication or lost permission can invalidate a pending action. Refresh discovery when tools change. Split large calls into bounded pages. Outputs over 512,000 bytes fail rather than returning partial JSON.

The executable [TypeScript client](examples/client.ts) and [Python client](examples/client.py) run against a loopback fixture. Run `cd apps/server && bun test test/studio-mcp.test.ts` from the checkout with Bun and Python 3. The test creates and disposes of the server, credentials, signer and sample records. The examples check the tool list, read/write isolation, repeated requests, changed input, expiry and signed webhook delivery. Their explicit loopback guard keeps the exercises away from a real tenant.

## Manifest, runtime and data

- Set `version: 1` in `app.yaml`. Declare the stack, output directory, entry, permitted routes, environment names, host capabilities, operations and optional functions, schedules and connections. Values for environment names belong in the secret store. Any data included in frontend files can become visible to users.
- A tool references separate input and output JSON Schema files. A read uses `list` or `get`. Writes use `create`, `update`, `delete` or `decide`, with an explicit business permission and required approval. The decision handler is reserved for `decide`. Inspect discovery as each intended role after publication. A disabled operation must be absent from discovery and rejected on a direct call.
- The host creates a one-use launch bound to origin, environment, organization, user, app and release. Exchange it within 60 seconds. An app session lasts up to ten minutes and is checked on each privileged request. Close it on exit. Request a new launch on expiry. Embedded documents use the host message channel. An external runtime must send its registered origin and use the dedicated runtime API without workspace cookies.
- The production issuer and key set are advertised per app under `/api/apps/identity/{orgId}/{appId}/production/.well-known/`. A managed data request goes through the application gateway. The gateway passes a short-lived scoped assertion to the managed service. Neither a database password nor the workspace signing key belongs in client code.
- A managed file is private, bound to the active workspace, app, environment and owner, and limited to 256 KiB. A data watch refreshes gated results periodically. Each poll checks current access. An approved function consumes a reviewed, versioned expression definition. Arbitrary privileged functions and credentials cannot be installed by a browser.

### Embedded forms

Use a submit button and a local `submit` handler. The embedded host honors required fields and delivers a local submit event without opening a browser destination. React handlers can read the fields with `new FormData(event.currentTarget)`. Use the declared runtime operation for a write and present the returned receipt for review. Do not use a form action URL, `form.submit()` or a second network channel. A hosted page handles its own submission.

## Workspace data and events

The manifest may request `chat.search`, `calendar.read`, `tasks.search`, `wiki.search`, `drive.search`, `connectors.list` and `model.summarize`. Grant capabilities in the host and review the proposed request and selected data outside the embedded page. The host applies current workspace permissions. A paid summary also needs a configured model, an estimate and available budget.

Configure the receiving HTTPS endpoint and select `release.activated`, `operation.committed` or `schedule.elapsed`. Save the signing secret once. The receiver must tolerate duplicate and out-of-order deliveries. A signed JSON envelope carries `version`, `id`, `type`, `appId`, `orgId`, `releaseId`, `createdAt` and `data`. Match the organization and app against the receiver's registration before dispatch. A notification never grants access to the referenced record.

1. Capture the original body bytes. Reject a timestamp more than five minutes from the receiver clock. Verify the HMAC-SHA256 of `webhook-id.webhook-timestamp.` followed by those bytes, using the base64 key after `whsec_`. Compare a `v1,` base64 signature from `webhook-signature` in constant time. Use the tested [TypeScript](examples/webhook.ts) or [Python](examples/webhook.py) helper.
2. Check the signed ID against the header, validate the schema and atomically enqueue once per event ID. Return 2xx for accepted or previously accepted events. Do not redirect. Complete the response within eight seconds. Check Activity for status, attempt count and the next attempt.
3. Network errors, 408, 429 and 5xx can retry after 5 seconds, 30 seconds, 2 minutes and 10 minutes. Other HTTP failures are terminal. Rotating a destination cancels old pending deliveries. Reconcile missing events against durable release and operation records.
4. A manifest can define up to 12 distinct schedules using `id`, `everyMinutes` (5–10,080) and an optional nonnegative `offsetMinutes` smaller than the interval. Windows are aligned to UTC. Use `schedule` and `scheduledAt` to reconcile downtime. This is a current-window trigger. Use a durable application ledger when every missed interval must be replayed.
