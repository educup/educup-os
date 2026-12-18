# GitHub Projects rollout

## Set up access

1. In the workspace GitHub settings, verify the installed organization, repository selection and suspension status. A project manager needs both connector management and posting rights. Grant the app read access to organization Projects and issues on the selected repositories. Only enable writes for organizations that have chosen two-way sync. Check the permissions reported in the project editor after changing an installation.
2. Verify webhook signature configuration and the installation's event subscriptions. In particular, check Projects, project items, issues, comments, pull requests, reviews and checks. Existing apps may need their owner to enable new subscriptions. Reconcile after a missed delivery. Never paste a token, webhook secret or private response into a support ticket.
3. For chat cards, turn on link previews and choose automatic cards, compact cards or links only. Start with a public issue and a pull request. Check that viewing a card leaves the original URL, fragment, message timestamp and unread counts intact. A bookmark points back to the message and still requires access.
4. For private resources, link a personal GitHub account and explicitly grant one hour of read access. The workspace must permit private reads. In the project editor, use the private section to open an organization and a project. The live view requires both personal and installation access. It does not copy private issue text into workspace tasks. Close the view, revoke consent, then verify that reopening it reveals no private details.

## Verify private changes

Use a synthetic issue in a private repository on a private organization Project. The signed-in person needs posting rights in the workspace and issue editing rights on GitHub. The GitHub App needs read access to Projects and write access to issues. Keep the private view open, review the destination and title, and confirm the edit. Verify it on GitHub. Restore the original title there and check that the live view reflects the change. Reopen the view if a delivery was missed. Verify that no shared task was created.

Test issue creation, descriptions, comments, assignments and Project fields separately. Review the exact repository, issue and proposed change before confirming each operation. Use synthetic data and a consenting test identity. A private view gives no permission to publish the same data to a workspace task. Verify the resulting issue and Project item directly in GitHub, then reload the private view. Check the reverse direction by editing a disposable field on GitHub and confirming that the new value appears. Restore only a value that still matches the test edit.

If the issue changed, the grant expired or the request timed out, check the current issue and Project item directly on GitHub before considering another edit. A missing acknowledgement can mean the write succeeded. Revoking the grant prevents further edits and leaves completed edits in GitHub.

## Enable one public project

Open the existing project in Tasks on the web or desktop, or use the project picker on mobile. Choose the installation, a public organization project and the repositories to include. Review the repository destination policy. Map only the fields needed. Match each local option to one remote option, and choose either a board column or a status. Use inbound mappings for verified people and parents. Do not assume that a login string proves identity.

Review the preview before confirming. One-time import ends on its last page. Inbound and two-way connections continue in the background. The initial confirmation fixes the mode, destinations and mappings. Two-way publication requires separate consent. Enabling description writes can publish local text to a public issue. Existing tasks require an explicit selection and confirmation of the title and destination. Internal comments stay local. The separate GitHub comment composer publishes only the reviewed text.

## Verify and recover

- Confirm the same page twice in a disposable fixture. Look for a single linked task per issue identity, including two repositories with equal issue numbers. Check that a second Project containing an existing issue cannot silently reassign it.
- Check the connection state, last successful sync and failures. Use **Sync activity** to inspect the latest 25 workspace and GitHub events. Personal writes are excluded. Use **Refresh status** to read the current state. Use **Request sync** to queue a pass for the selected active inbound or two-way connection. Repeated requests before the worker starts share a pass. A request during processing schedules a follow-up. An outstanding GitHub retry delay still applies after pausing and resuming. A signed event can mark a connection due. A minute worker claims due pages with leases. Paused, disconnected and completed connections do not start new background pages. If access was revoked, restore the intended grants before resuming.
- For conflicting edits, inspect both values and choose a source for each field. Reload the conflict if either side changes before confirmation. If a publication or comment times out, check the actual GitHub destination and delivery record before taking further action. Blind retries can duplicate external content.
- To roll back, pause active connections, allow in-flight operations to settle and check remote writes. Restore the previous application image and keep additive tables and checkpoints. Do not reverse the migration journal or delete tasks, issues or comments. Disconnecting a project preserves its links and work.
