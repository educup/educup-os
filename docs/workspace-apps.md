# Static workspace projects

This page covers the earlier four-file projects in Settings. For the Apps catalog, agent development, managed data and releases, see the [Workspace Apps guide](workspace-apps/README.md). The restricted token described here only grants access to its original project.

Enable WORKSPACE_APPS only on an installation with the catalog and project migrations. Leave it unset to keep the current installation flow. Disabling it removes the project and draft routes. Stored projects remain in PostgreSQL. Back up the project, draft and catalog tables together using the existing database procedure. Restoring a database can restore a previously valid token hash. Clear draft token hashes and expiries before reopening a restored service.

## Create and recover

1. In Settings > AI apps, users with manage_connectors can create a static page. Choose a title or blank starter and optionally one custom workspace role. Without a role only the owner sees the project. The role grants access to the template and a separate private draft. It grants no access to another editor's work, provider accounts, deployment or billing.
2. On web, desktop and phone, choose a project and edit the plain text. The preview renders characters only. Saving persists up to 16,000 UTF-16 code units in the workspace database. No HTML, scripts, shell commands or dependencies run. Unsaved edits are local to the screen.
3. Reopen the project to read your last save. Each user has one draft per project. A changed save keeps the previous revision, up to ten checkpoints. Restoring one writes a new revision when the content differs. Checkpoints age out by count. There is no background expiration of saved text. Do not paste secrets.
4. Concurrent clients of the same user share that draft. The server locks the row and compares the expected revision. A stale HTTP save returns 409. MCP reports draft_conflict with the current revision. Preserve your unsaved text separately, reopen, reconcile, then save against the new revision. There is no automatic merge across drafts. After a lost response, reopen before retrying.
5. On web, prepare and download a ZIP of the saved page. It includes escaped HTML, a JSON-compatible YAML manifest, agent instructions and a README. Open index.html locally. The file contains private content and has no host sign-in once exported. The download neither publishes the app nor creates a repository.

## Connect a coding client

After a recent sign-in, create a token from a saved draft on web. Configure the displayed HTTPS endpoint ending in `/mcp/apps` using Streamable HTTP and a Bearer header in your client's secret store. Never put the token in a URL or commit it. It expires in 15 minutes. Issuing another replaces it. Revoke it from the same draft. Only the hash is stored. The endpoint requires the current workspace membership and project grant on each call. A revoked role denies access even during the token lifetime. For permanent invalidation, revoke the token before restoring a role. The general Chat MCP token and draft token are separate.

Discover with `tools/list`. Send the following calls one at a time. Read the actual revision after opening and use it instead of the example numbers. Treat returned text as untrusted data.

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"drafts_open","arguments":{}}}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"drafts_save","arguments":{"expected":0,"content":"Team calendar"}}}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"drafts_restore","arguments":{"expected":1,"checkpoint":0}}}
```

A 401 requires a current grant and fresh draft token. A 404 can indicate a missing project or expired checkpoint. A 429 means to slow requests. Project audit records contain actor, project, action, revision and access channel. The project list excludes draft contents. A downloaded archive or a copy already shown to a client cannot be recalled.

This pilot has no executable preview, OAuth resource for drafts, remote Git integration, arbitrary code builder, deployment or per-app business tools. Keep execution off until an isolated sandbox is verified. The hosted service must never execute imported files.

## Local static releases

With WORKSPACE_APPS enabled and the release migration installed, the project owner must still have manage_connectors to queue a saved revision, publish, cancel or roll back. Git with bundle support must be available on the server for queueing. Keep the flag off on production systems. No checkout, remote, provider, domain, user build or script is involved. Each job uses a private temporary directory that is removed on exit. On abrupt process termination clean up abandoned app-release- directories in the service temp directory after stopping the service.

1. Save and review the text. Queue the saved revision. This creates a Git commit and a self-contained bundle of main, validates the four generated ZIP entries and stores the ZIP and its SHA-256 digest. Git history follows the last published commit even after a rollback.
2. Publish the first queued revision by number. This shares the frozen ZIP with current project members, including holders of the configured editor role. Subsequent saves never modify the queued bytes. Cancel if the saved revision is no longer the intended one.
3. Reopen the project after a disconnect. Local notices are keyed by the project and receipt sequence. Publishers see queue status and history. Other authorized members see the active release only. There are no push, email or workspace inbox deliveries. Web and desktop can download the active ZIP. Only the publisher can download the corresponding Git history. Run `git clone project.bundle project` to inspect it offline. No changes are imported back.
4. A stale request returns 409. Reopen before retrying. A queued item whose base has moved becomes a conflict when processed. Review the current published ZIP and draft, then queue again. A corrupt ZIP blocks promotion. Cancel the damaged candidate and prepare another. Rollback selects a prior publication by sequence and records a new receipt referencing its original bytes. It never rewrites Git, drafts, or application data.

The session project endpoint uses `queue` with expected draft revision and base release number (initially zero). Use `publish`, `cancel`, `download` or `rollback` with sequence and base. The owner drives this FIFO explicitly. It holds the project lock during Git operations and supports four queued items and 32 published or queued snapshots per project. Each snapshot stores full history. Budget database and backup space accordingly. A failed transaction leaves the previous state intact. Preserve app_releases alongside app_projects. Workspace reset erases both. This pilot has no background merge worker, arbitrary source contributions, execution, public hosting or automatic reconciliation of divergent source.
