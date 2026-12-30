# 0368. Let T3 Code read and resolve incidents on the existing MCP

Status: accepted. Extends [0281](0281-external-agents.md), [0294](0294-t3-code.md), [0308](0308-alerts-layout.md) and [0315](0315-conversation-access.md).

## Context

A person mentions the T3 Code agent in an alert's thread and asks what is happening, or asks it to close the incident. The agent could read the thread's words, but not the alert's state, its repeats or its last signal, and nothing let it move the alert to Resolved. A model may also act on a signal that is no longer the last one: the monitor fires again, or a person reopens the incident, between its reading and its call.

## Decision

Add three tools to the T3 Code agent's current `/mcp`: `list_incidents`, `get_incident` and `resolve_incident`. They use the same connection, identity check and grants. There is no new server, credential, address or setting. `resolve_incident` needs the `write` scope.

An incident is the root of an alerts channel with an alert on it (ADR 0308). A reply in its thread identifies it, so two alerts in one channel are never confused.

### Whose authority

Every call names `request_message_id`, the person's original message, and passes the checks of the other contextual reads: the bridge's binding, the request not edited, deleted or stopped, and the messages it lets the agent read. On top of them, the author of that message must read the alert's conversation now, and to resolve must be able to post there, read past the cache. The author acts, never the owner of the bridge. A workspace agent stays in the conversation that asked. A personal agent keeps its owner's conversation access.

The server proves who asked, where and what they may do. It can't prove what their words meant: the tool's text tells the agent to resolve only what that person asked to resolve, and `signal_after_request` says when a signal came after the request.

### State

`status` is the board's (open, in progress, resolved). `source_state` is what the monitor last said. Resolving changes the first alone, as a person's triage does, so an alert can read resolved and firing. The next firing signal reopens it, as before.

### Resolving what was read

`get_incident` returns an opaque `signal_version` made from the count, the last request's digest and time, the source's state, the last history line and how many times people reopened it, bound to the request. `resolve_incident` requires it, with a reason. One transaction locks the request, the binding and the alert's row, reads the rights again, compares the version with the locked row, applies the board's own rules (`patchForumPostIn`) and writes the audit entry. A different version is refused. A retry whose version still stands finds the incident resolved and does nothing: no event, no audit entry. After a new signal or a reopening the same retry is refused.

A person's reopening leaves no trace in the signals. The root keeps its count in `meta.alertReopened` and its time in `meta.alertReopenedAt`. The server checks both the signal and the reopening time against the original human message. When either event is newer, even a fresh read under the same request cannot resolve it. No migration is needed.

A post its app must confirm (ADR 0295) keeps that rule: the request goes to the app once, the answer is `pending_app` and the status doesn't change.

The answer carries the incident read again after the commit, through `get_incident`.

### Audit

`external_agent.incident_resolved` (or `external_agent.incident_requested`, pending on the app) names the agent, the person on whose behalf it acted, the message that asked and the reason, never the alert's words. A reason with a credential or an email address is refused.

## Consequences

- Resolving posts no message and notifies nobody. The board updates as with a person's triage.
- An alert that repeats every few seconds may refuse several calls. The agent explains what changed and waits for a new request.
- A version read under one request can't be used under another.
- The audit names the requester and distinguishes a confirmed resolution from a request awaiting the source app.
