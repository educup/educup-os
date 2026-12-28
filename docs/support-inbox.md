# Support with Intercom

Support is an optional workspace app. Intercom owns provider conversations, teammates, tickets, contacts, state and messages. Support owns local queues, notification state, personal views, private drafts, collaboration and approved links. A workspace can have several independent installations. The separate Intercom forum integration and its signed resolution callback continue to work without this app.

## Start a pilot

1. Use a sandbox account, synthetic contacts and controlled recipients. Install database migrations 0576–0578 in order. Run the API and its normal background workers with durable encryption keys and a public HTTPS address. Configure a server-side credential through one of the paths below. Leave customer workspaces disconnected during verification.
2. In **Settings → Apps → Support**, open the Intercom connection. Verify the workspace name, API region and proposed sender. A person with the workspace's `manage_connectors` permission can configure it. This alone grants no access to a conversation.
3. Map each operator to permitted queues, including **Unassigned** separately when needed. A teammate ID maps to a single operator per installation. Select **Read** and only the required additional grants. When roles are specified, the operator must retain at least one listed role. Check the displayed permissions, enabled queues and exclusions.
4. Start with writes, contact details, tickets, assistant and panels off. Choose a history window and retention, preview the estimated conversation count, then apply. Zero history starts from activation. The window uses provider update time, including older conversations that change within the window. The maximum is 3,650 days and retention must cover the window. The estimate describes the conversation count at preview time. Check progress separately after activation.
5. Register the connection-specific webhook shown in settings. Compare the read-only queue with Intercom across states, unassigned work, teammates, access restrictions and long histories. Test pause and reactivation, provider failures and role removal before extending the pilot. Verify the actual grants and plan with the account owner.
6. Connect a personal sender or deliberately select an authorized shared sender. Preview and enable provider writes separately. Test with two people and one controlled contact. Verify the sender, received content, note privacy, local chat, lost acknowledgments and assignment in Intercom. Enable the optional assistant and individual panels only after checking what data each will receive.

### Credentials and identity

| Path | Configuration | Effective identity |
| --- | --- | --- |
| Workspace or personal OAuth | Set `SUPPORT_INTERCOM_CLIENT_ID` and `SUPPORT_INTERCOM_CLIENT_SECRET`. Register `/api/app/support/oauth/callback` on the public origin with Intercom. Select US, EU or AU as appropriate. | The workspace connection supports projection. Personal authorization must identify the mapped teammate in the same Intercom workspace. |
| Operator-provisioned private app | Set `SUPPORT_INTERCOM_WORKSPACE` to the **OS organization ID** and `SUPPORT_INTERCOM_PRIVATE_TOKEN` through the server's secret store. Set the matching app secret for webhook validation. | The token belongs to one installation. Never paste a token into a chat, panel definition or browser request. |
| Shared sender | Explicitly enable the option for each mapped person when allowed by the organization and provider. Check the preview. | The provider shows the installation's verified author. The OS history retains the individual operator. An unverified inbox seat fails closed. |

Intercom permissions are an additional constraint. Request read access to the chosen resources and directory, then only the exact write capabilities the pilot needs. A local mapping cannot grant an Intercom seat, upgrade a plan or change provider permissions. Reconnect after changing OAuth scopes. See [OAuth](https://developers.intercom.com/docs/build-an-integration/learn-more/authentication/setting-up-oauth), the [REST reference](https://developers.intercom.com/docs/references/rest-api/) and [webhooks](https://developers.intercom.com/docs/references/webhooks/webhook-models).

## Operator guide

Open **Support** in the workspace or from **Me** on a phone. Select the account before choosing a queue. A direct alert opens the referenced installation and resolves the latest authorized version of that case. A moved or inaccessible case can disappear from the list.

- **Work the queue.** Choose an inbox or a saved filter, a provider state and a sort direction. Waiting for a customer is a view. Search covers the retained, authorized projection across pages. Contact lookup requires contact scope. The initial import and a delayed sync can leave temporary gaps.
- **Investigate.** Read the timeline and load older parts as needed. Use Details for the contact and related records. Presence and typing refer to this workspace. They cannot tell you who has the same case open in another client. Refresh after a version change and review the latest activity before acting.
- **Respond.** Reply can contact the customer. Internal note goes to the provider. Team chat stays in OS. Each has a separate draft per person and case. Review the exact account, destination, author, body and files. Changing destinations never sends an existing draft. Attachments are selected locally and should be rechecked after navigation or a restart. Quick replies require supported chat channels and cannot be combined with files.
- **Escalate.** Preview the text and audience before creating a private task, posting in an allowed channel or starting a managed private forum discussion. Link existing forum posts, messages, tasks, tracked GitHub work, missions, Wiki pages and files only when you can access them. The link does not give anyone access to its destination. A managed forum thread follows confirmed state updates. Reading, marking an alert or accepting an event cannot resolve a provider conversation.
- **Ask for assistance.** The selected workspace agent can summarize, investigate, improve, draft, translate or suggest an operation using the authorized context. Treat model output as a proposal. Inspect and explicitly use it before reviewing delivery. Pausing assistance leaves manual work available. A panel effect has an independent human decision.
- **Recover a write.** Inspect per-case results even after a bulk review. If a send is uncertain, check the provider timeline and operation history before reconciling it. An interrupted send can have succeeded remotely. Do not create a second request while the outcome is unknown.

### Permissions by example

Give a reader `read` with one team queue. Add `chat` for local collaboration and `contacts` only for selected contact fields. A responder can have `note`, `reply` and `triage` with a verified sender. `edit`, `tickets`, `outbound` and `bulk` are independent, with bulk additionally requiring the underlying operation. `share`, `assist` and `panels` do not imply one another. A panel reader, requester and reviewer also require the corresponding tool and actor grants. Two human identities are required for a reviewed effect. See the [panel integration guide](support-panels.md).

### Provider support matrix

The adapter identifies itself as Intercom REST 2.19. This table describes the implementation and its synthetic test surface. A specific tenant still needs a live capability check.

| Workflow | In Support | When to use Intercom |
| --- | --- | --- |
| Queue, search and state | Open, closed and snoozed work, AI and handoff indicators when supplied, per-operator read markers, filtering and ordered pages | Full historic or provider-only search, custom inbox rules and unsupported filters |
| Conversation actions | Reply, note, assign or unassign, team transfer, tags, allowed attributes, snooze, reopen and close with confirmation | Priority changes, unsupported attributes and operations missing from the account API |
| Composer | Escaped message text with line breaks, file attachments, supported reply options, macro and article lookup, controlled outbound messages for a linked contact | Advanced formatting, unsupported variables, channels and provider-side automation |
| Tickets | Separate customer, back-office and tracker records, type-specific creation, conversion, linking and supported updates. A customer reply requires a customer ticket. Cross-posting is disabled. | Unsupported custom fields, type administration and unsupported audience changes |
| Customer context | Explicitly granted identity fields, notes, segments and allowed attributes, contact search over linked records, related cases and permitted resources | Unavailable page history, provider-only recommendations or data outside the chosen field set |
| Reporting | Grouped counts and median available durations, assignment alerts, deadlines, local presence and local chat | Full provider analytics, billing, automation and Fin administration |
| Extensions | Browser MCP Apps with strict resource and tool grants. Desktop and phone show projected data and host controls. | Network-dependent or native integrations outside those grants |

Workload groups retained visible conversations by queue and provider assignee. Active counts open records. Waiting requires a waiting timestamp. Overdue means the stored deadline has passed. Reply and close medians use available provider durations in seconds, with missing values omitted. A missing measurement differs from zero. The last successful sync and watermark contextualize the counts. These figures can differ from Intercom reporting windows and business hours.

## Operations

- The webhook at `/api/support/intercom/<connection-id>` verifies the signature against the original bytes, the app identity and event time before accepting a receipt. Subscribe to the supported conversation, ticket and contact changes for the enabled scopes. The limit is 2 MiB. The worker fetches authoritative state, processes paged update windows with overlap and revisits older records. The provider's [conversation endpoint](https://developers.intercom.com/docs/references/rest-api/api.intercom.io/conversations/retrieveconversation) is the source for on-demand detail.
- **No data.** Verify workspace, region, enabled flag, operator mapping, active membership, team, unassigned queue, role and history window. Check connection health and import completion. Refresh after access changes. A revoked operator loses access even with an old link.
- **Delayed or missing items.** Check last success, watermark, queued receipts, retry time and failed receipts in connection health. Honor rate limits. Resolve permissions, resource availability or service errors before retrying a failed receipt. Verify the same external ID under the same installation and object type.
- **A write is unavailable.** Check write enablement, granted action, sender account, destination, seat and current version. Reconnect stale identity grants. Review again on the current case. A two-minute abandoned send becomes uncertain and must be reconciled. Completed webhook receipts and terminal operation records age out after 30 days. Pending and uncertain records need resolution.
- **Retention.** The local projection expires in bounded batches and removes associated case work and links. Expiring challenges and presence have independent lifetimes. The server stores selected provider data, encrypted credentials, working drafts, private chat, link metadata and decision records. Independent forum posts, tasks, audit events and provider records have their own lifecycles. Removing a mapping is an access change. Removing an installation is destructive to its local records.
- **Rollback.** Turn off writes first. Pause the assistant, remove allowed panel placements, stop sync and disable the account as necessary. Reconcile outstanding receipts before removing credentials or restarting work. Keep applied migrations and decision history. A rollback to the earlier app must leave the additive schema intact. Existing forum callback handling is independent.

## Reproduce without a live account

Run each test file from its package with Bun. The engine suite includes `test/support-desk.test.ts`, `test/support-inbox.test.ts`, `test/support-alerts.test.ts`, `test/support-panels.test.ts` and `test/support-escalations.test.ts`. Run `test/support-desk.test.ts` in the server, `test/support-desk.test.tsx` in web and `test/features/support-desk.test.tsx` in mobile. The fixtures use local data, a simulated provider, isolated databases and controlled effects. They do not certify any live account's entitlements or approve a customer rollout.

## Automatic reply suggestions

The first three minutes of a new conversation allow time for greetings and assignment. The automatic worker checks the latest customer message after that window. A workflow notice can follow the customer while the provider still reports them waiting for staff. The assistant sees that public notice as context. Human replies, ambiguous bot authorship or an AI agent answering instead can suppress the suggestion. Established conversations, shared tickets and manual drafting have no opening delay.

After a case changes, the inbox hides the suggestion while the worker checks the current messages and permissions. A tag change can keep the same suggestion without another model call. A changed message, participant, assignment or policy can invalidate it. The ready count includes only suggestions for current case and policy versions. If verification fails, draft manually.

In the support access settings, choose an internal workspace assistant, give yourself assistant access for the relevant queues and turn on suggestions for new messages. Preview the policy before applying. Each change renews consent under the current manager's own support identity. Disable the option to stop dispatch and clear the existing suggestions. For operators, grant assistant access only to people allowed to see those queues and use that agent. They can inspect suggestions while provider writes are off.

Only new customer-visible messages in open conversations or shared customer tickets qualify after the initial import. The model sees public messages, including prior public replies. The job skips private notes, team chat, attachments, local drafts, contact properties, panels and tools. Only enable it if that processing is permitted for the workspace. The proposed reply expires within a day. An operator must check the text and select **Replace the reply draft** before using it. Sending still requires review and explicit confirmation.

**Sync status** shows the workspace's UTC daily count and estimated monthly spend. The worker reserves up to USD 0.025 per attempt from USD 5 per calendar month with a 60-attempt daily limit. Warnings start at 80%. These estimates apply to automatic support drafts only. The provider's billing records are authoritative. A timeout does not trigger automatic resubmission. Changing the connection does not reset the counters.
