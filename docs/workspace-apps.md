# Static workspace projects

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
