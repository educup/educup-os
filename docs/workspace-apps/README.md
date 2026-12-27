# Workspace Apps

Use **Apps** to run an internal tool, add a link or take a reviewed project from a private draft to an immutable release. A member can use a published app without installing a development tool or opening a GitHub account. The workspace checks access every time a client asks for source, records, a decision or a runtime session.

- [Build an app with an external coding client](quickstart.md)
- [Install, budget, diagnose and recover](operations.md)
- [Integrate a business client or a webhook receiver](protocol.md)
- [Pilot measurements and outstanding provider checks](validation.md)
- [Original plain-text projects in Settings](../workspace-apps.md)
- [Architecture decisions](../adr/0359-workspace-app-runtime.md)

## Start on the built-in path

1. Apply the normal migrations and set `WORKSPACE_APPS=true` on the server and background workers. Leave the optional provider settings unset. Sign back in or reload to refresh the installation configuration.
2. Under **Apps → Workspace settings**, a person with `manage_connectors` chooses who can create projects. Initially, only these managers can create projects, the workspace allows 50 active apps, both spending limits are zero, independent review is on and automatic publication is off.
3. Select **New app**, describe the goal and audience, and choose a starter. The static option supports embedded use and the built-in business records. It can run without GitHub, Cloudflare, a model subscription or a new database. A managed backend, live command execution and independent hosting each need their own setup.
4. Review the setup, then create the project and a private draft. Ask a second person with source and review rights to review a submitted draft. Integrate that exact revision. Under **Releases**, request publication, check the version, digest, previous release, changes to data and cost, then have an authorized publisher decide. A saved draft, a passed build and an approved merge are separate from release approval.
5. Open the app as a second member. Check their own records, share an app link, and repeat after removing access. A link, favorite or pin confers no permission. Pinning adds a navigation shortcut for that member.

On a phone, open **More → Apps** to use a workspace project. **App Store** remains the integration catalog. **Support** opens the support inbox.

## Work with a team

| Need | How it works |
| --- | --- |
| Discover a tool | Search by name or category. Use Favorites, Recently used, My apps or Manage. Workspace links open their own website and keep its existing sign-in. |
| Change code | Open a draft, browse or search files, inspect a checkpoint, edit and save. Each change checks the draft head. Copy a restricted preview link for someone already authorized. |
| Recover previous work | In Changes, inspect the history and compare revisions. Restore writes a new checkpoint. Older versions remain available. A stale head requires a new comparison. |
| Resolve simultaneous edits | Independent paths combine on the current main revision. A conflict identifies paths. Choose the main version, the draft or a manual resolution and repeat checks. Changed approval inputs require another decision. |
| Control rollout | Publishers can approve, decline, restore or withdraw. Withdrawal removes the live app and blocks runtime access. It preserves versions, workspace data and the migration record. |
| Investigate a job | In Activity, select an environment and optionally a draft. Filter by job, release or revision prefix. Reconnect using the durable ID. Private command output is visible only to its authorized requester. |
| Manage integrations | Check declared and allowed connections, service availability, usage, runtime permissions and event delivery history. Grant only what members need. A data selection prompt belongs to the host, outside the app. |
| Use a phone | Open the catalog, pin, share, launch, review receipts, edit small files, compare and restore, submit, review, publish, roll back and inspect jobs. Large source edits, provider setup, advanced access, token management and manual conflict resolution can continue in the browser on the same app. |

## Choose access deliberately

`personal` starts with the owner. `grants` uses explicit people and role grants. `workspace` adds run access for workspace members. `public` and `hybrid` permit anonymous hosting of the released public paths only. An anonymous visitor receives neither a workspace credential nor membership. The internal route of the portal starter requires a verified app session.

Ownership, administration, source access, review, publication, data operations and spending have independent checks. A workspace administrator who can publish an app may still need a source grant to edit it. A run-only member cannot browse private files. Team decisions require membership in the relevant team role. Users cannot decide their own leave request. Creating an integration or granting app access does not make it a workspace administrator.

For a personal transfer, review the proposed recipient, budget, role assignments, external resources, personal credentials and active jobs. The proposed owner must accept. Reconfigure grants, credentials, webhook delivery and billing after acceptance. Archiving revokes app access. Inventory and retire external resources separately to stop provider billing.

## What stays outside the app

The host holds sign-in credentials, provider secrets and the workspace session. The embedded document is a scripts-only sandbox with an opaque origin. A transferred message port carries typed requests and responses. Access to a workspace search result requires host approval and a selected subset. The app cannot opt itself into a new capability by adding a manifest line. A model request also needs a valid estimate and available budget. Never put credentials or production records in a project, example, preview or downloadable archive.
