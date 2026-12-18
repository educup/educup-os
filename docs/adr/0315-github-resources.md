# 0315. Resolve GitHub references per reader

## Context

Messages, Tasks and Development can refer to the same issue. A URL establishes neither permission nor synchronization intent. Workspace installation, verified identity and personal Git access have different audiences (ADR 0156).

## Decision

Parse references before applying the generic preview limit. Retain original destinations and use canonical keys only for grouping. A URL never identifies a synchronized item. Join verified provider IDs within organization and connection, with Project membership separate from work item identity.

Check message provenance (ADR 0278) or task access before reading. Anonymous API reads can only return public data. Private reads require current installation scope, explicit consent, verified user identity and object access on every request. Until all checks are available return no private card. Never fall back to an installation or coding token.

Keep reads free of message and agent effects. Synchronization requires independent project configuration. Recheck authorization at every write checkpoint and reconcile ambiguous creates before retrying. Private discussion is never an input to synchronization.

## Consequences

Failures leave the original URL usable. Public API budgets can limit coverage. An installation upgrade alone cannot enable private cards or outbound synchronization.

## Operating limits

Personal consent to read private GitHub previews, projects and issues lasts up to one hour. An opt-in callback consumes a single-use state bound to the linked account and workspace. Processes share a sealed, versioned grant in PostgreSQL. Disconnecting the account, removing membership, revoking consent or disabling private GitHub access for the workspace clears it. Turning off link cards alone leaves authorized project reads available. Renewal requires fresh opt-in. The server discards refresh tokens. Each read checks identity, membership, installation, repository scope and resource access. A visible private card is checked again after one minute and on focus or reconnection. Private cards stay out of the shared query cache. Signed resource webhooks send a workspace invalidation without repository names or resource identifiers. Readers coalesce bursts and reauthorize. Access changes refresh immediately.

The private pilot intersects the viewer’s GitHub App user token and the workspace’s active installation. Only explicitly selected repositories in that organization can supply issue details. Private Project data stays in the foreground reader and expires on a visibility change, account switch or revocation. It is not copied to Tasks, search, offline storage or the worker queue.

A viewer with posting rights can confirm one title change on an unlocked issue in a private repository within a private Project. Validate the project page and selected repository against both identities, then use only the viewer credential for the mutation. The request binds the issue ID, URL, project and previous title. Serialize competing edits within this service and reread the issue before writing. External writers can still race that comparison because GitHub has no conditional title mutation. Check the returned issue and grant, return only success or a generic error, and never queue or retry an ambiguous write.

Private issue editing also supports descriptions, labels, assignees, project fields and explicit external comments. The viewer must have current GitHub access even when administering the workspace. Agents cannot borrow a person’s grant. Refuse incomplete field or choice lists. Compare the selected field with its last observed value before editing and leave other fields alone. Creating an issue requires a private destination selected by both principals. Check the returned issue and revalidate the private project before adding it. These are separate GitHub mutations. A failure after creation may leave an issue in the repository without a project card. Check GitHub before taking any further action.

Reserve each confirmed operation durably before sending it. Store only the scope, an irreversible delivery identifier and request digest, a checkpoint and operational metadata. The worker never retries private changes. A repeated confirmation cannot post a second comment or create another issue. A permission loss, timeout or mismatched response requires a fresh check. Private endpoints require a signed-in person and are unavailable through MCP and the CLI.

The project editor discovers public projects, installed repositories and field choices. Its preview is read-only. The first confirmed page binds the manager, project, destinations, mode and field mapping. Changes to previewed data invalidate confirmation. One-time imports finish on the last page. Recurring connections reconcile through a leased worker, with signed events marking them due. A configuration change or lost access must prevent further writes. An absent item never authorizes deletion.

Only unrestricted workspace tasks are eligible for public synchronization. Publishing a new task requires confirmation of the destination and exact title. Conflicting fields require explicit choices against current revisions. GitHub can change between a check and a mutation, so ambiguous delivery records must survive restarts. Private Projects use a separate live view under both credentials. Even a restricted local task can be seen by workspace administrators, which makes it unsuitable for storing private issue content.

External comments use a dedicated composer for the manager who configured an active two-way sync. Before posting, validate the selected public repository, public Project, item and issue again. Reserve the request identifier durably. An interrupted write requires checking GitHub before starting another submission. Fetch up to 30 current comments directly from the issue with GitHub attribution. Webhook delivery records contain no comment body.
