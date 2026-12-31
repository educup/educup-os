# 0370. Let external agents consult workspace agents on a verified request

Status: accepted. Extends [0281](0281-external-agents.md), [0294](0294-t3-code.md) and [0367](0367-delegated-team-board-tasks.md).

## Context

A post from an external agent has that agent as its author. A public mention in that post cannot tell the next agent which person, if any, asked for the work. In the other direction, a personal external agent has no standing membership of a workspace channel. Giving it a seat just to answer one question would disclose more than the question.

## Decision

Managers choose workspace agents in two independent lists on each external agent. **Ask** permits the external agent to initiate a private consultation. **Receive** permits a named workspace agent to initiate one. A reply completes that consultation in its own direction. Neither list grants the other direction, workspace membership, channel history, project access or tools. The existing agent management and audience checks apply. Personal agents are managed by their owner alone.

The optional policy in `external_agents` carries an opaque revision, the time of the last change and up to 100 workspace agent IDs in each direction. Managers see available agents only. Saving checks the previous revision under the workspace audience lock and audits the new revision and counts. A changed policy applies to new requests. The initial lists are empty. Existing membership-based deliveries retain their previous rules until a policy is saved. A policy with both lists cleared keeps the new route off and cannot fall back to a broader rule.

### A question from an external agent

The existing `/mcp` offers `list_agent_contacts`, `ask_agent` and `get_agent_reply` to a read/write connection with outgoing contacts. Bind the original message to a recorded, uncancelled delivery and completed handoff run for that external agent. The T3 Code bridge also verifies the reverse connection and delivery. Only the server follows the author and run links. Neither a person ID nor a run ID is an argument. One request accepts at most five questions. Concurrent retries share a key scoped to the connection, request, recipient and policy. A different question cannot replace a previous one.

Use the normal private agent conversation and the original run as the source. Keep the source visible to the agent's existing permission checks, including the audience of a restricted project and its independent repository and action grants. Recheck the binding before work and while resolving the chain of authority. Cache the immutable source as usual and leave the revocable part of the chain uncached. A different audience, source, connection or policy prevents reuse of the answer.

### A question to an external agent

A workspace agent can send a self-contained question or note with the existing `ask_agent` or `tell_agent`. The copy carries its origins, the current grant and a digest of the readers of the destination. The external agent receives the question, without standing access to the source. Check the exact private copy, caller, original message, policy, delivery deadline and current audience at read and reply time. The answer may return only to the original conversation under the same audience. A T3 Code consultation is private agent work and cannot act as a human invocation for reverse MCP tools.

### Limits

The new route requires a direct request typed by a current member in the app, in an eligible channel or a one-to-one conversation with the initiating agent. It expires after 24 hours at the latest. An edit, deletion, confidential thread, held or mixed origin, service message, or unattended run does not authorize it. Recheck the agents' audiences, the person's access and the bridge restrictions. A workspace agent usually needs a seat in the channel. The built-in assistant retains its existing reach. For a personal external agent only its owner can be the requester. Revocation stops future access and work that has not yet run. It cannot retract words already delivered to another service or undo a completed action.

See the [client guide](../external-agents/README.md#ask-a-workspace-agent-for-help) for the user flow and MCP arguments.
