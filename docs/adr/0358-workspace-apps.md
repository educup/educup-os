# 0358. Separate installation identity from workspace app execution

Status: accepted for local trials. [ADR 0359](0359-workspace-app-runtime.md) extends the opt-in installation with separate development, review, runtime and business surfaces.

Use InstallationContextV1 for host-resolved bindings. Match all fields exactly and require fresh membership and action authorization independently. Changing the connection, audience, resource or revision invalidates an approval. External MCP panels need no builder. Repository creation, linking and task access are independent grants. No task credential may create repositories.

Start with an opt-in registry for workspace links. A linked app remains responsible for its own access controls. Opening it never sends a host credential and archiving a link never deletes the target. Keep app code and provider credentials outside Chat. Do not enable development or business MCP resources until resource binding, delegated authority, isolated execution and live revocation pass independently. Use separate provider owners and reconcile uncertain billable operations before any retry.

## Local evidence

Run `node apps/web/scripts/apps-pilot.mjs` after the frozen install. Linux loopback, Node 26.15.0, Vite 8.3.4, one 63 to 64 byte JavaScript module, ten sequential pairs, nearest-rank p50/p95 in milliseconds. Start through transformed GET 4.42/76.72, write through WebSocket update and verified GET 1.20/5.05, server replacement with retained file through GET 3.74/13.83. All pairs completed and closed servers and removed fixtures. Same Node process, warm filesystem, no browser paint or remote scheduling. Proceed with local Vite only.

No provider calls or billable resources. Local compute cost unmetered. Cloudflare and fallback startup, cold provisioning, concurrent capacity, preview isolation, SSO, RLS, geographic availability including Cuba, mobile and desktop rendering, DNS, TLS, provider billing, activation and propagation remain unverified. These block rollout. Use only synthetic fixtures until the relevant gates pass. A frontend restore must preserve database history.

## Operator trial

Apply migrations normally. Leave WORKSPACE_APPS unset to omit the catalog and its mutation routes. To trial, enable it and restart. With a signed-in session and normal CSRF protection, a connector administrator can POST `{"name":"Hours","category":"Time","url":"https://example.com/hours","audience":"personal"}` to `/api/app/organizations/{orgId}/apps/links`. Use `workspace` for all members. Never put tokens in links. Search under Settings > AI apps. A missing section means no visible entries or a disabled feature. DELETE the same path with `/{appId}` appended to archive. A 403 requires a fresh membership and management check. A 404 can indicate an archived entry. No linked service changes. Back up the catalog and its audit events with the existing database backup. Disable the flag and restart to hide the feature without deleting records.

## Static project follow-up

Allow private plain text checkpoints and portable static export before enabling any runtime. Use a per-project, per-member row with pessimistic locking and expected revision checks. Only the host session may issue a 15 minute draft token. The separate draft resource exposes three fixed text operations and no shared Chat scopes. OAuth and sandbox execution remain gated. See [operator and agent instructions](../workspace-apps.md) for limits and recovery.

## Local release decision

Use a transactional per-project queue for the static pilot. Persist the generated ZIP, a standalone Git bundle and receipt together. A session checks current ownership and connector management on each decision. A project lock orders decisions and a base sequence prevents stale promotion even after rollback to identical content. The latest publication or rollback receipt determines the current artifact. A release notice reads this same record inside the authorized project view so reconnects cannot create duplicate deliveries. Keep Git optional outside this feature. Full bundles and an explicit human queue trade throughput and storage for recoverability at pilot scale. See [limits and recovery](../workspace-apps.md#local-static-releases).
