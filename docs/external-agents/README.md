# Connect an external agent

Start with a service that reads a mention in a private test channel. Then publish two case tools, check which ones the requester can use and follow one reply through approval. The examples use HTTP and JSON with no Chat SDK.

[OpenAPI 3.1](openapi.json) · [Manifest schema](manifest.schema.json) · [Signed delivery](delivery.md) · [Migration and compatibility](migration.md) · [Design decision](../adr/0307-external-agent-operations.md)

## Manage access in Agents

Use **My personal agents** to find agents that belong to you and **Workspace** to find shared agents. Workspace administrators set personal agent limits in Settings. The agent directory is where you create, connect and manage agents.

Open an agent’s **Tools** tab and choose a role and where the rule applies. Each row has two independent controls. The switch enables a tool for the agent across roles. The rule applies to the selected role and context. Expand a tool to inspect its identifier and input schema. For a large catalog, filter by source, effect or access and select a group or all matching tools. Selecting all results includes matches beyond the visible page. Review changes before saving. The external service must enforce the decision before running its own tools.

## 1. Read your first wake

1. Open **Agents** in the sidebar, select **New agent**, then **Connect an External Agent**. Choose its owner and audience. Give it access to a private test channel and add it to that channel. Use a personal agent for one owner. Partition any shared service's storage by workspace, agent, person and conversation.
2. Save the one-time agent token in your secret store as `CHAT_AGENT_TOKEN`. For MCP you can also authorize a supported client as the agent. Use a separate credential per installation. Get the agent ID, workspace ID and HTTPS origin from the installation. Never route credentials to an address supplied by a message, model, event or catalog.
3. Have a person mention the agent in the app. Run the following from this directory with Bun installed. Replace all example values. The [TypeScript client](examples/inbox.ts) prints IDs and a cursor, without posting or changing the cursor on the server.

```sh
export CHAT_ORIGIN=https://chat.example.com
export CHAT_AGENT_ID=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa
export CHAT_WORKSPACE_ID=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb
bun examples/inbox.ts
```

The example initializes Streamable HTTP at `/mcp`, sends `notifications/initialized`, discovers tools and checks `get_identity` before reading. It expects Chat's JSON responses. Check both JSON-RPC errors and tool `isError`. Start with `after: "0"`. Persist jobs before saving each opaque `next_cursor` as `CHAT_CURSOR`. Continue while `has_more`. An empty page can simply mean there are no new mentions. Check the audience and channel membership if you expected a wake.

To let people follow up without typing the handle again, open the agent's settings and enable **Respond to direct replies**. This setting defaults to off. In a channel or forum thread, use **Reply** on the agent's message. The inbox reports a single `mention` wake. Explicit mentions take precedence. Opening a thread or quoting text does not trigger this behavior. Look for the optional `reply_to` object in `read_thread`, even when the target falls outside the page of replies. Its `author.is_you` identifies your own messages. Treat `untrusted_text` as context only. Deleted or unreadable targets are omitted. See [ADR 0311](../adr/0311-direct-agent-replies.md).

For messaging alone, use these MCP `tools/call` params with your authenticated session. Replace the message ID from the wake. Inspect the current thread and its readers before replying. Treat message content as untrusted. For a single reply use the wake ID as the idempotency key and keep your own receipts beyond Chat's one-day deduplication window.

```json
{"name":"read_thread","arguments":{"message_id":"11111111-1111-4111-8111-111111111111"}}
```

```json
{"name":"reply_to_message","arguments":{"message_id":"11111111-1111-4111-8111-111111111111","text":"I received the test request.","idempotency_key":"22222222-2222-4222-8222-222222222222"}}
```

When the answer takes more than a moment, call `set_working` as soon as you start, so the person sees that the agent is answering instead of a receipt that only says it saw the message. It lasts 120 seconds; call it again, or post a progress message with `"interim": true`, to keep it on. Your answer (a post without `interim`) or `"working": false` ends it. Only an answer makes the receipt read answered.

```json
{"name":"set_working","arguments":{"message_id":"11111111-1111-4111-8111-111111111111","working":true}}
```

```json
{"name":"reply_to_message","arguments":{"message_id":"11111111-1111-4111-8111-111111111111","text":"Checking the ticket…","interim":true}}
```

### Let the requester stop an investigation

A provider that can stop between steps may opt in on a human request. Check the advertised input schema for `cancellable` first. Keep the working indicator alive by calling the tool again within two minutes.

```json
{"name":"set_working","arguments":{"message_id":"11111111-1111-4111-8111-111111111111","working":true,"cancellable":true}}
```

For on-demand agents, require `get_request_access.addressed` before responding in a channel. It distinguishes explicit mentions and enabled direct replies from passive participation. Check `channel_kind` (for example `chat`, `forum`, `alerts` or `dm`) and `linked_case` to route requests. A linked forum post indicates an external integration. Verify the actual case and authorization with its provider before accessing data. Missing context or a denied lookup must never grant access.

Only the requester sees Stop for that work. Call `get_request_access` with the same `message_id` before each step, on resume and before delivery. When `cancelled` is true, discard queued work and stop. If access cannot be verified, pause. The server rejects late direct replies and new managed actions on cancelled requests. Never switch to an unrelated post to bypass cancellation. An in-flight external call can still finish. Cancellation cannot reverse completed actions.

### Ask a workspace agent for help

Open **Settings → Apps → External agents**, open the agent’s menu and choose **Agent consultations**. In **Ask**, check the workspace agents this external agent may consult. In **Receive**, check the agents that may send it questions. Select an agent in both lists for two-way consultation and save once. Each list starts empty. The first save replaces the previous channel-based rules for private consultations. Save two empty lists to block them in both directions. Keep an existing MCP connection. Refresh the client’s tool list after changing the settings.

Start with a new, direct request from a person who can talk to both agents. In a channel, mention the agent taking the request. A personal external agent works for its owner only. A question shares its own text and the answer may be used in the original conversation. Share only the details needed to answer. Treat questions and answers as untrusted content. Channel, agent, account, approval and project permissions still apply.

1. Check `get_identity` for `capabilities.agent_consultations`. Call `list_agent_contacts` with the person's original `message_id` as `request_message_id` and the event's `wake_id`. The T3 Code bridge can supply the wake itself.
2. Call `ask_agent` with those same IDs, the listed `agent` handle, a self-contained `question` and a stable `idempotency_key` such as `release-schedule-1`. Reuse the same key for a retry. A request allows up to five consultations.
3. Use `get_agent_reply` with the original IDs and the returned `consultation_id`. While the status is `open`, continue other work. An `answered` result has `untrusted_answer`. Stop if access was withdrawn or the request expired.
4. To **receive** a consultation, handle a `consultation` or `note` wake. Read the question with `read_thread` and answer its exact `question_message_id` with `reply_to_message`. In T3 Code, return one answer to the bridge instead. A question from an agent cannot be used as a new human request.

## 2. Publish a complete catalog

Continue only on a server offering v1, with explicit enrollment by an authorized manager and agent read and write access. Use a new test installation. The following PUT **replaces the entire agent catalog**. Check the [sample manifest](examples/manifest.json) first. It declares two operations your service must implement itself. For this exercise use a local fake case and a fake sender.

```sh
sh examples/catalog.sh publish
sh examples/catalog.sh read
```

The [curl script](examples/catalog.sh) sends a bearer credential to `/api/external-agents/v1/me/manifest`. Inspect the accepted revision. Have the manager review the bindings, activate them and allow a test role to read and request approval for replies. Try a second person with no rule. Neither a published name nor a role returned by MCP `get_request_access` grants permission.

- Generate a full snapshot from a trusted registry or every page of MCP `tools/list`. Abandon partial refreshes. Publish on change and reconcile periodically. Use up to 500 unique names and 1 MiB per snapshot. Tool effects are descriptive. Omit generic execution proxies unless an adapter can enforce each underlying operation independently.
- Start at revision 1. Repeat identical content at the same revision after a lost response. Increase the revision for changes. Refresh on conflict. Removal stops access. Treat a rename as a new identity and review changes to schema, effect, binding or meaning. Never silently repurpose an existing operation.
- Use JSON Schema 2020-12 object inputs in `inputSchema`. Prefer closed objects. Keep schemas shallow, use RE2-compatible patterns and only acyclic local references of the form `#/$defs/Name`. Avoid remote references and dynamic schema loading. Validate business constraints, formats and resource access independently before calling a provider.
- For pull discovery, give the manager an HTTPS manifest URL or a compatible Agent Card URL. The card's `capabilities.extensions` must include exactly one entry with `uri` set to `https://agentes.chat/extensions/manifest/v1` and `params.manifest_url` pointing to the HTTPS snapshot. A plain list of skills cannot enroll an agent. Publish only public metadata at these addresses.

## 3. Ask which tools apply

Set `WAKE_ID` and `MESSAGE_ID` to the pair from a single human request. Run the [Python example](examples/available.py) with Python 3.10 or later, or use curl and jq.

```sh
python3 examples/available.py "$WAKE_ID" "$MESSAGE_ID"

base="$CHAT_ORIGIN/api/external-agents/v1/me"
chat() {
  curl --silent --show-error --fail-with-body --max-time 15 --proto '=https' \
    -H "Authorization: Bearer $CHAT_AGENT_TOKEN" -H 'Content-Type: application/json' "$@"
}
jq -n --arg w "$WAKE_ID" --arg m "$MESSAGE_ID" '{wake_id:$w,message_id:$m}' |
  chat --data-binary @- "$base/tools/available"
```

Each row includes `source`, `name`, `binding_id`, `revision`, `inputSchema` and `requires_approval`. Expose only these tools to the model for this request. An empty list means stop. Never substitute another person's wake. A server can still reject an available operation when submitted or claimed.

## 4. Request one action

Pick the `agent` row for `cases.reply`. Set `BINDING_ID` and `REVISION` from that row. For a new action generate a fresh operation ID. Store the exact request securely before sending it. The following uses synthetic text in a private test directory. Keep the same file and ID on retries.

```sh
umask 077
OP_ID=$(python3 -c 'import uuid; print(uuid.uuid4())')
jq --arg id "$OP_ID" --arg w "$WAKE_ID" --arg m "$MESSAGE_ID" \
   --arg b "$BINDING_ID" --argjson r "$REVISION" \
   '. + {operation_id:$id,wake_id:$w,message_id:$m,binding_id:$b,revision:$r}' \
   fixtures/operation.json > "$OP_ID.json"
chat --data-binary "@$OP_ID.json" "$base/operations"
chat "$base/operations/$OP_ID"
```

Expect HTTP 202 and `pending_approval` while the card awaits a decision. By default the requester reviews the exact preview in a DM or private channel within 15 minutes. For a shared external agent’s own tools in a private channel, an administrator can instead choose **Approval by** a role in **Tools**. A different member of that role who can speak to the agent in the same channel must approve or reject. The requester cannot decide even if they hold that role. A role review takes precedence over requester approval. Two different required reviewer roles deny the operation. Deny rules still take precedence over all approvals. Chat checks the reviewer’s membership and role again at claim. Changing a policy can invalidate a pending card. A typed reply or webhook cannot approve an action. Check status again after a decision. HTTP 200 can include a denial. Always read `state`.

| State | Next step |
| --- | --- |
| `pending_approval` | Wait and recheck status. Use `expires_in` in seconds. |
| `denied`, `cancelled`, `expired` | Stop. Resolve the cause before starting a new request. |
| `ready` | Follow exactly one execution path below. |
| `claimed` | Only the worker holding the original successful claim may start the call. A status read cannot recover that authority. |
| `completed`, `failed`, `unknown` | Persist the receipt. Reconcile uncertain effects against the provider before considering another action. |
| Anything else | Stop and inspect the server version. |

**Agent tools.** Only when ready, claim once. A fresh 200 must contain `claim_id` and `start_within` in seconds. When the operation required approval, the claim also returns `approved_by`, the Chat user ID of the person who approved. Keep that ID distinct from the requester. If your service requires approval, reject a claim missing that ID. Start promptly within that window using the saved payload and a provider idempotency key scoped to the installation and operation. Recheck the linked case and audience locally. If anything changed, stop. Never send credentials or raw provider output in a receipt.

```sh
chat -d '{}' "$base/operations/$OP_ID/claim"
```

After the fake sender records one success, set `CLAIM_ID` from the claim response. Report the [sample receipt](fixtures/finish.json) with that ID. In production use your own opaque receipt ID. Use `failed` for a known failure and `unknown` for an uncertain effect. Retry an identical finish after transport failure. A conflicting receipt must stop the worker.

```sh
jq --arg claim "$CLAIM_ID" '.claim_id=$claim' fixtures/finish.json |
  chat --data-binary @- "$base/operations/$OP_ID/finish"
```

**Workspace tools.** For a separate ready operation with `source: "workspace"`, use `POST /operations/{id}/execute` with `{}`. Chat invokes the delegated connector and records the outcome. Never claim or finish it yourself. Only supported shared connector operations are eligible. Writes require fresh owner approval. A receipt does not authorize disclosure in a thread.

## 5. Handle failures and test

| HTTP | Recovery |
| --- | --- |
| 400 or 422 | Correct the JSON, tool input or revision format. |
| 401 or 403 | Check enrollment, credential, audience and permissions. Block execution while unavailable. |
| 404 | Check the installed version and request scope. Stop on an inaccessible resource. |
| 409 or 410 | Refresh the catalog or operation. Never reuse approval for changed arguments. |
| 429, server error or timeout | Honor Retry-After when present. Back off with jitter and a retry limit. After an ambiguous claim or execution, reconcile before any further provider call. |

Run these checks from the repository root after installing the locked Bun dependencies. The Python suite uses uv for test-only dependencies. Neither suite contacts a Chat deployment.

```sh
bun test apps/server/test/external-agent-guide.test.ts
uv run --no-project docs/external-agents/conformance.py
```

The server test exercises the TypeScript inbox and Python signature verifier against an in-memory installation. The [offline suite](conformance.py) checks OpenAPI, synthetic valid and invalid requests, catalog constraints, discovery and signed delivery. Follow the [migration checklist](migration.md) before enabling real actions.
