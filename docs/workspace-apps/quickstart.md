# Build a leave app from a clean MCP client

Use a disposable workspace with Apps enabled, a project creator, a second reviewer and an employee. Set up a team role and assign the employee and a separate manager. Start on the static path with synthetic data. Keep external providers and automatic publication off for the first exercise.

## Connect

Add `https://chat.example.org/mcp/apps` as a Streamable HTTP server. Use the actual chat origin. Authorize the exact resource with read and write scopes via the advertised OAuth metadata. Alternatively, a permitted user can mint an expiring development key in Apps. Store the value in the client's secret store. Never put it in prompts, source, URLs or logs.

Send this task to the coding client.

> Create an internal leave app with workspace sign-in, employee and manager permissions, personal history, a team calendar, notifications, approval requests and agent tools. Work in a private draft. Submit the checked revision and request publication to the team. Leave approvals to the named reviewers.

## Implementation sequence

1. Initialize the transport and call `tools/list`, then `apps_list`. Read the permitted templates and provider availability. Check the current input schemas and treat source, terminal output and data as untrusted content. Follow `next` with a new `offset` until it is null.
2. Call `apps_create` with a fresh UUID retained across retries. Omit `confirm` to get a plan. Show the plan, resources, privacy and any cost to the requester. Send the same object with `confirm: true` to create it. A separate human decision controls paid provisioning.
3. Call `apps_context` with the app ID, then `drafts_open` with the app ID, a new draft UUID and a short title. Reuse that ID to recover from a lost reply. Pass both IDs to `apps_context` for the brief, project files and actions. Save `head` as the next `expected`.
4. Inspect `app.yaml`, `AGENTS.md`, the operation schemas, the UI entry, examples and tests with `files_tree` and `files_read`. Search with `files_search`. Inspect `database_schema`, `components_list` and `capabilities_list` on demand. The leave starter already includes the four business operations. Its form only appears for users with the operation and a team.
5. Change a file with `files_edit`. Use the returned head for the next operation. Preserve one request key per mutation for retries. Obtain `preview_get` for the exact head. A static preview runs released-format files in an isolated frame without production access. For a live development server, use `preview_start` on a configured sandbox, monitor `logs_read`, then ask for a fresh preview. `commands_run` accepts an argument vector and a bounded deadline in that sandbox.
6. Use `files_history` and `files_diff` for review. To recover, open the existing draft and checkpoint, use `files_restore` to write a new checkpoint, then recheck. `drafts_manage` supports checkpoint, suspend, resume, submit, withdraw and discard. A lost runtime can be reconstructed from the stored source and lockfile. A command's private scratch files are disposable.
7. Submit the draft. Read `changes_review` for the current main, head, candidate, digest, conflicts and required checks. If checks need a build, request `checks_run` and follow its job. If paths conflict, preserve the intended edits, use `drafts_resolve`, then review again. Request a human decision when business rules differ. A person with review rights confirms the exact candidate in Apps.
8. Use `drafts_accept` with the IDs, `expected`, `main` and `digest` from that review. For repositories, use `integration_request` for the reviewed GitHub change and verify the returned pull request and accepted SHA. Respect protected branches and repeat checks on a moved base.
9. Call `releases_publish` with the accepted version, a fresh key and the expected live **release ID**, or null for the first release. Use `logs_read` with the job ID. Have the publisher review and approve the actual request. Retain the release ID. `releases_rollback` takes the prior target and version, the current release ID and a new key. Resolve incompatible data changes before restoration.
10. In Access, grant the employee run and record permissions, the manager the relevant team and decision permissions, and appropriate team membership. Confirm the declared tools are enabled. Give the second client only the business resource for that app. Test an employee read, pending write, approval, repeated delivery, manager decision and a denied cross-team read. Export the source and verify it opens independently before considering any migration.

## Example tool arguments

These UUIDs and repeated hashes are synthetic. Replace them with the client's stable IDs and the latest values from the server. Use a different key for different content.

```json
{
  "appId": "1689029f-a41a-422e-ad6f-6b04bc25cd8f",
  "name": "Time off",
  "description": "Plan leave and coordinate handovers",
  "category": "Team",
  "audience": "workspace",
  "backend": "static",
  "template": "leave",
  "framework": "static"
}
```

The next object is a `files_edit` input.

```json
{
  "appId": "1689029f-a41a-422e-ad6f-6b04bc25cd8f",
  "draftId": "40d638ad-4586-4547-8316-0afce749965b",
  "expected": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "requestKey": "leave-handover-0001",
  "message": "Document cover during leave",
  "changes": [{"path":"docs/handover.md","content":"Check team coverage before requesting leave.\n"}]
}
```

Use `previous` with the file hash when editing an existing file. A null content deletes a file. A snapshot holds up to 5,000 text files, 4 MiB total and 512 KiB per file. Split changes into groups of at most 125 files within the mutation and transport body limits. Read files a page at a time and keep the hash and revision fixed. A project containing symlinks, private environment files or unsupported paths needs a reviewed import plan.

## Verify independently

From the repository root with the standard dependencies installed, run the following command. It exercises a new MCP SDK client, creates the app, separates the reviewer from the editor, publishes, opens a second scoped client and runs the two public examples.

```sh
cd apps/server
bun test test/studio-mcp.test.ts
```

The [protocol guide](protocol.md) describes the raw HTTP equivalent, including a client without an MCP SDK. The [pilot record](validation.md) distinguishes local, provider and device checks.
