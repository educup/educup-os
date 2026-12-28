# Install and operate Workspace Apps

## Bring up one workspace

1. Back up the database and the deployment's key-wrapping material. Apply the normal server migrations. Run server and workers at the same revision. Configure the canonical HTTPS `PUBLIC_URL`. Keep Apps off to check the previous installation flow. A signed-out request for the auth configuration should advertise no enabled Apps feature. There should be no Apps menu entry and a direct development request should be unavailable.
2. Set `WORKSPACE_APPS=true`. Restart all roles. Begin without a provider profile. Verify the [static exercise](quickstart.md) with two accounts. A built-in app with no managed database, external repository, public audience or external build can be developed and released here. Owners can also add HTTPS links to existing tools. A link does not proxy an external sign-in.
3. Use the workspace owner to choose the creator policy, number of apps, region, spending limit, GitHub installation, review and automatic publication settings. Add people and roles separately. Verify a run-only member cannot open a private draft, mint a development key, change policy, read source or publish via a direct request.
4. Add one optional capability at a time in a disposable organization. Test a denied request and credential rotation before sharing it. Only then configure the intended organization with its own secrets and limits. To suspend new use, disable Apps on every role. Revoke outstanding provider access and withdraw hosted versions separately when necessary.

Keep `WORKSPACE_APPS_PROVIDERS` in the server's secret store. It is a JSON object indexed by OS organization UUID. A missing organization cannot use someone else's profile. This is a syntactically valid example with synthetic IDs and placeholders. The prices are illustrative integer cents. They are not provider rates. Remove unused sections, replace every placeholder and serialize to one line for environment-file loaders. Do not commit or send the filled object to a client.

```json
{
  "a30c80dd-4fc3-415d-9d87-a553825ca88a": {
    "rates": {"backend": 2500, "sandbox": 4, "build": 6, "deploy": 2, "domain": 15},
    "sandbox": {
      "controlOrigin": "https://control.example.net",
      "previewOrigin": "https://preview.example.org",
      "token": "replace_with_random_base64url_control_value_before_use"
    },
    "cloudflare": {
      "account": "11111111111111111111111111111111",
      "zone": "22222222222222222222222222222222",
      "token": "replace-with-provider-api-token",
      "customHostnames": false
    },
    "supabase": {
      "organization": "sample-workspace",
      "accessToken": "replace-with-scoped-operator-credential",
      "regions": ["us-east-1"]
    }
  }
}
```

Isolate the untrusted preview site from the workspace and the controller. Use host-only cookies. The preview can use per-draft Workers on the provider domain described below. A public app domain is optional. Example domains illustrate the configuration syntax. The profile parser rejects unknown fields. Invalid provider settings raise a configuration error when the profiles load. Inspect server logs and verify an authenticated catalog request before initiating any work.

### Internal publication with a private repository

To start with previews and internal publication, use a profile like this one. Supply the existing installation credentials through the deployment secret store.

```json
{
  "00000000-0000-4000-8000-000000000001": {
    "internalOnly": true,
    "monthlyLimitCents": 1000,
    "rates": {"backend": 0, "sandbox": 5, "build": 2, "deploy": 0, "domain": 0},
    "sandbox": {
      "controlOrigin": "https://control.example.net",
      "previewOrigin": "https://example.workers.dev",
      "token": "replace-with-an-independent-control-secret"
    }
  }
}
```

Replace every example value. Use rates that cover the configured instance type, execution limits and provider charges. `monthlyLimitCents` caps workspace estimates. It grants no spending authority. The workspace owner can open `/org/<organization-id>/apps?settings=workspace` and review the monthly limit and GitHub installation. When there is one installation and an initial positive ceiling, the setup shortcut fills in both fields locally and keeps a second review required. Only Save applies the policy. Set a separate budget on each app in Access. The built-in static template works without purchasing a container session.

`internalOnly` restricts new projects, changes to their audience and publication to internal use. Omit `cloudflare` and `supabase` from that profile. A GitHub-backed project still requires a private repository, a checked candidate, the expected merge and the workspace review policy. The workspace serves the immutable verified artifact. This route cannot publish a public or hybrid app, run a managed migration or replace a hosted release. Withdraw hosted releases and reconcile the provider before changing modes. A changed delivery policy invalidates pending publication approvals.

## Source control and publication

**GitHub.** Configure the server's GitHub App in the standard way. Install it in the intended organization, grant repository administration for repository creation and Actions policy, contents and pull request access for source and review, and include newly created repositories. Deny unrelated installations. Select the installation and matching organization in workspace policy. A regular creator does not need a GitHub account. A personal credential, source read grant or task token cannot substitute for the installation.

- A new repository uses a deterministic private name derived from the app UUID. Verify the Actions policy is off before adding workflow content. On an interrupted creation, inspect the installation, repository ID and ownership marker and resume the original request. Stop on any conflicting owner.
- For an existing repository, select an authorized branch, inspect the import, confirm the baseline, review the existing integration policy and run checks in isolation. Relinking changes the baseline. It leaves the remote branch and the live release intact. Use a protected base branch and require the reviewed SHA. Never publish just because a push arrived.
- Keep both automatic settings off during the pilot. A paid operation still needs its own approval. Download a source archive and a Git bundle. Validate the latter with `git bundle list-heads backup.bundle` and a disposable clone. Compare the expected branch heads and inspect `git log --all`. An exported repository does not contain database records, application secrets or uncommitted provider state.

**Cloudflare delivery.** Set `WORKSPACE_APPS_ORIGIN` to an isolated HTTPS parent such as `https://apps.example.net`. Configure proxied wildcard DNS, matching TLS and the route permissions for that dedicated zone. Reserve it for Apps. Confirm the account and zone belong together. Provide the narrow Worker, asset, deployment, route and optional custom hostname access required for that profile. Monitor account quotas before onboarding new apps. Do not route a production workspace domain through the app worker.

- For GitHub-backed builds, connect the intended organization in Workers Builds. Use a dedicated validation worker. In `cloudflare.buildAccount` set `githubOwner`, decimal-string `githubOwnerId`, the validator's 32-hex `worker` ID, its `tokenId` UUID and the reviewed `command`. A per-repository override under `cloudflare.builds["12345"]` uses `worker`, `trigger` UUID, `tokenId` and `command`. The trigger's deploy command must do nothing. Keep automatic branch deployment disabled. The validation worker must have no production credentials or production deployment rights.
- Verify the accepted commit, connection, trigger and build result. Only the host deployer can upload reviewed bytes to the app worker. The deployer verifies script ownership, disables direct preview URLs, validates the route and tests both the Worker version and its asset marker before accepting a deployment. A version mismatch, unrelated route or pre-existing unowned worker blocks promotion.
- For a custom domain, first publish a hosted version. Enable Cloudflare for SaaS and its fallback origin on the isolated zone. Set `customHostnames: true` only on an account supporting custom metadata. Use a **DNS-only** customer CNAME to the generated app host and set the exact TXT challenge at `_workspace-app.<customer-host>`. Check the records with public resolvers. Keep both in place through verification. The app maps the customer's exact hostname to the same owned worker after the hostname and certificate are active. Cloudflare describes [the two routing modes](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/configuration/hostname-routing/) and [the fallback origin](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/start/advanced-settings/worker-as-origin/).
- Verify HTTPS on the generated and customer hosts, an anonymous request to a declared path and a denied request to a private path. Open the latter from the workspace. Detach in Apps before removing DNS, confirm the host and exact route have been released, then remove the customer's records. An operator's replacement route is preserved.

## Isolated live previews

The built-in static preview does not need a container. For dynamic execution, use the separate deployment in `deploy/studio-sandbox`. Confirm container availability and approved spending with the provider first. Install dependencies in the root and this directory, then run the following commands there with the intended account selected and Docker available.

```sh
bun install --frozen-lockfile
bun run test
bun run build
```

Inspect the generated plan. Configure the Worker with `CONTROL_TOKEN`, `CONTROL_ORIGIN`, `PREVIEW_ORIGIN` and `WORKSPACE_ORIGIN` through the provider's secret manager, then deploy the reviewed Worker, Durable Object and container configuration. Use a 40–128 character random base64url control value shared only with the server's sandbox profile. Route the exact control hostname to that deployment. No other origin should expose the command interface. Use either dedicated wildcard routing or the per-draft relay configuration below.

### Per-draft Workers on the provider domain

1. Reserve a control hostname under an existing zone. Set `PREVIEW_CONTROL_HOSTNAME` to the bare hostname and `PREVIEW_WORKERS_ACCOUNT` to the Cloudflare account ID when building. Set `CONTROL_ORIGIN` to the HTTPS controller origin, `WORKSPACE_ORIGIN` to the workspace origin and `PREVIEW_ORIGIN` to `https://<account-subdomain>.workers.dev`. The built-in provider URL and version URLs for the controller stay disabled.
2. Store a separate account-scoped Workers Scripts Edit token as the controller's `RELAY_TOKEN` secret. Restrict its scope to the intended account. This permission covers other scripts in that account. Use a dedicated account if that reach is inappropriate. The deployment credential, relay token and workspace control token have separate lifecycles. Only the controller receives the relay token. The sandbox and generated scripts receive neither token.
3. Run `bun run typecheck`, `bun run test` and `bun run build`. Review `cf deploy --prebuilt --dry-run` with the intended secret bindings and deploy that build. Verify both the authenticated control request from the workspace and a denial without credentials. If an edge browser challenge applies to machine requests, coordinate a narrow rule for the controller hostname, fixed server addresses, HTTPS POST method and operation paths. Keep authentication, rate limits and the other security products in place.
4. On the first open, the project records an ownership tag and creates an inert script for exactly one draft hostname. Its only binding forwards to the gateway. It receives no application source. The gateway exchanges one single-use launch code for a short-lived host-only cookie and rechecks the workspace ACL for each read. Check that another origin cannot use that session, then suspend the preview and verify both the script and container disappear. A refresh of a paid session may reuse its original lease and expiry. A stopped session or dependency change needs a new opening decision.
5. To withdraw the deployment, stop new preview work, suspend active drafts and reconcile outstanding leases before disabling the relay token or deleting the controller. Inspect the stored ownership tag before retiring an interrupted relay. A missing or different tag must leave an unrelated script intact. Restore the previous deployment and profile together when rolling back. A server predating these optional profile fields requires its previous configuration.

For dedicated gateway domains use the [Terraform module](../../deploy/studio-sandbox/domains/README.md) with protected remote state. It owns only two fixed gateway records and routes. The Worker deployment owns code and runtime bindings. Per-app workers, uploads, application hostnames and preview sessions remain with the corresponding provider adapters. Do not put the same resource under two owners.

The environment runs from a checkpoint with a bounded lifetime and no production secrets. Use the reviewed image and dependency lockfile. A warm update can reuse the same dependency recipe. A changed recipe requires a fresh environment. The current idle and maximum session intervals are five and fifteen minutes. A command may run for up to 120 seconds. The workspace must remain reachable from the preview gateway so it can recheck the scoped preview pass. Treat preview links and command output as private. Explicitly suspend a live draft and inspect container usage when ending a pilot.

## Optional managed data

Use a dedicated Supabase organization and an approved region in the profile. Confirm project creation, disposable branching, third-party auth, migrations, private storage and managed function access in a test project. The operator's management credential stays on the server. Permit only the selected organization, and use separate organizations when isolation or billing requires it.

Prepare a private keyring offline. The generator creates a new file with mode 0600 and refuses to overwrite an existing path. Import its contents into `WORKSPACE_APPS_ISSUER_KEYS` using the deployment's secret mechanism. Securely retain the current copy for recovery.

```sh
umask 077
bun scripts/app-issuer-key.ts /secure/issuer-new.json
bun scripts/app-issuer-key.ts /secure/issuer-rotated.json /secure/issuer-new.json
```

The second line with a previous keyring is the rotation example. The new ring preserves up to five earlier public keys. Publish matching keys on every role. Check issuer discovery and key refresh at the provider before retiring a previous verifier. Keep issuer URLs stable across restore and hostname changes.

1. Request a managed backend with the exact estimate and region. Reconcile by organization, immutable project reference, deterministic name and task before repeating an interrupted provider request.
2. Verify the registered third-party issuer and public discovery endpoints, a project publishable key, data isolation and matching workspace binding. Use a disposable branch with production data copying disabled for compatibility checks. Confirm that the branch was deleted after testing.
3. Review additive migrations and their order. Reject destructive changes and rewritten migration history. Apply only unapplied steps, then verify the protected operation, binding, policies, files and functions. Retain the migration ledger permanently. Frontend rollback must leave successfully applied compatible migrations in place.
4. Test two users, a second team, an unrelated app and an expired session with synthetic fixtures. Recheck after removing an employee. Test file ownership, team visibility and function grants through the gateway. Confirm the application's logs, archive and browser network requests contain no operator credentials.

## Budgets, logs and recovery

The server ceiling and the workspace and app spending limits apply together in integer cents. Users with spending access see alerts at 80% and at the limit in the web overview and mobile activity view. Usage includes reservations. Provider invoices can differ from these estimates. The period starts at midnight UTC on the first day of each month. Queued, running and uncertain work reserves its estimate across period boundaries. A provisioned recurring backend continues to count. Approvals are tied to the requested meaning, price and actor. A separate optional `summaryModel` uses the configured model provider and the workspace approval surface. Verify its price and budget before allowing summaries. Compare Activity with provider invoices and set independent provider-side limits and alerts. In-app estimates cannot stop external or continuing charges.

| Symptom | First action |
| --- | --- |
| Apps absent or unavailable | Check the effective server flag, server/worker versions, migration journal, selected workspace and client installation configuration. |
| Empty list or missing tools | Check organization, active membership, app scope, source or run rights, enabled tools, release ID and the token's audience, expiry and write scope. |
| Changed draft or stale decision | Reopen the saved ID and current main. Review the new diff, resolve conflicts and obtain a new approval. |
| Waiting for an operator | Inspect the precise provider prerequisite and estimated cents. Check the app and workspace budgets, then the live approver's rights. |
| Timeout or unknown outcome | Inspect the Activity entry, attempt and provider receipt. Match existing resources first. Retry the same job with its latest retry digest when offered. Never blindly rerun an uncertain command or make a second paid request to work around a reservation. |
| Customer hostname stuck | Check the CNAME, TXT, zone, certificate and deployed worker. Publish the hosted version before connecting an alias. Verify again after DNS propagation. Resolve a conflicting route with its owner. |
| Failed release or migration | Preserve the prior release. Check the immutable version, provider head, active traffic split, migration ledger and compatibility proof. Repair the failed step before retrying. |
| Webhook retries | Verify original bytes, timestamp, destination, credential version and duplicate handling. Inspect delivery status. Rotate a compromised secret and reconcile missed events from application history. |

**Backups.** Take a consistent copy of the OS database, including app policies, projects, revisions, releases, ownership, queued operations, decisions and receipt history. Back up the wrapping keys and issuer separately. Keep repository bundles, provider project references, migration ledgers, storage exports and provider backups under the same tenant's retention policy. Record the last successful verification, current version identifiers and rollback target. Rehearse restoration to an isolated network with outbound jobs and customer delivery disabled.

**Recovery.** Stop new privileged work, retain incident evidence and take a fresh snapshot before repair. Restore the OS database and its matching keys. Compare the live provider project, repository head, release, data and storage independently. Reconcile unknown jobs against existing external receipts. Recheck grants and revoke stale sessions. Replay only confirmed missing actions using their original keys. Validate a denied cross-workspace read, business decision, app launch and withdrawal before re-enabling jobs and delivery. If only the UI needs recovery, approve a rollback to the last compatible immutable release. For incompatible data, block writes and restore a provider backup into a separate recovery project first. Do not overwrite production or automatically delete newer data.

**Retirement.** Withdraw the release, revoke grants and connected clients, disable outbound events, detach domains and archive after exporting required records. Separately verify removal or transfer of paid databases, branches, Workers, routes, build integrations and billing. Record provider confirmation. A retained database or archived repository can continue to cost money.
