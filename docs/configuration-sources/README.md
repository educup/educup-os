# Publishing configuration sources

EducUp OS accepts skills, instruction sections and MCP server definitions from a publisher you run. Your repository can stay private. Only send an explicit selection. Keep local settings, git credentials, tokens and unsaved work out of the selection. If you only need one skill, the regular manual import still accepts ZIP files.

## First publication

1. Open Skills → Configuration sources. Create a personal source. People with permission to manage workspace agents can also manage workspace sources. Keep independent publishers in separate sources. A source’s owner and workspace come from the signed-in session.
2. Copy the source ID and open Settings. Issue a credential with `read`, `plan`, `sync` and `skills:sync` for the example. Configure the value as the masked environment variable `EDUCUP_SOURCE_TOKEN` in the publisher's secret store. It is shown once. Rotation invalidates the old value, as do revocation and disconnect. Expiration defaults to 30 days, up to 90.
3. Run one of the following clients from this directory with your server origin and source UUID. Each publishes [the same delta](examples/manifest.json) with [one skill](examples/skill.bundle). Use an empty test source so an existing name cannot conflict. Repeat with the same input to verify that the catalog revision and resource versions remain unchanged.
4. Open Resources, inspect the entry and choose an agent under Agents. Enable a specific item or choose inheritance for compatible skills and instruction sections. A disabled override survives the next sync. Publishing alone gives the agent no access.

```sh
# Bash with curl, jq and openssl
bash examples/publish.sh "$EDUCUP_ORIGIN" "$SOURCE_ID"
# Python 3, standard library
python3 examples/publish.py "$EDUCUP_ORIGIN" "$SOURCE_ID"
# TypeScript with Bun
bun examples/publish.ts "$EDUCUP_ORIGIN" "$SOURCE_ID"
```

The [OpenAPI document](openapi.json), [manifest schema](manifest.schema.json) and [bundle schema](bundle.schema.json) describe version 1.0. The examples use HTTPS except for isolated tests on 127.0.0.1. Send JSON with `Content-Type: application/json` and `Authorization: Bearer <source credential>` to `/api/v1/configuration-sources/{id}` and its child paths. Do not follow redirects or log authorization headers, bodies, file names, command arguments or plan previews.

### Publishing protocol

1. Read `GET /status` with `read`. Use the numeric `revision` as `baseRevision`. The manifest’s own `revision` is your immutable label, for example a commit ID. Keep each resource's external `id` stable across renames. Identity includes its source and kind. Use a new ID when creating a distinct resource.
2. Send the manifest to `POST /plan` with `plan` plus the relevant kind permissions (`skills:sync`, `instructions:sync`, `mcp:sync`). A delta touches only its listed resources and explicit `removals` of the form `{"kind":"skill","id":"weekly-notes"}`. A complete snapshot can retire omitted resources in every kind that this credential can publish. Always use delta for a partial selection. Retirements, including an empty snapshot, require owner review.
3. Inspect creations, updates, retirements, unchanged resources, conflicts and required approvals. Resolve conflicts in the publisher and replan. If a name is taken, choose a different display name while keeping the ID. Never auto-rename an unrelated resource. For each `missingBlobs` entry send `{"planId":"…","digest":"sha256:…","content":"…"}` to `POST /uploads`. The content is standard padded base64 of the exact bundle bytes. Upload and apply require `sync` and appropriate kind permissions. An interrupted upload can be retried with the same bytes and live plan.
4. Leave the plan staged when approval is needed. Show the signed-in owner the plan ID and manifest digest. Open the pending review in Overview, inspect the affected content, credentials and commands, and accept or discard it. A management client can send `{planId,manifestDigest}` to `POST /review`. Modified content, new inherited items and new or changed MCP definitions need review. If permissions or inheritance change in the meantime, apply may request a new review. A publisher cannot approve a plan, grant access or run tools.
5. Send the plan’s `{planId,manifestDigest,baseRevision}` unchanged to `POST /apply` with `Idempotency-Key: <planId>`. Keep that key and body for a lost response. Reusing a key for a different plan fails. A successful apply rechecks authorization, the catalog and all referenced bytes before committing. Re-read status after an ambiguous result, especially once the plan has expired. Never replace a stale base revision in place.
6. Inspect `GET /resources` or `GET /history`. Pass the returned continuation cursor as `cursor` with the same filters until the last page. The default page size is 50 and `limit` accepts 1–100. Resources support `q`, `kind` and `state=active|retired|all`. Publisher reads expose metadata. Review, account configuration, access changes, copying and rollback require the signed-in management session and `X-Organization-Id` on the versioned API.

### File bundles

A bundle is UTF-8 JSON with the exact compact encoding of `JSON.stringify({files})`, with no indentation, BOM or final newline. Each entry has `path` first, then exactly one of `content` (text) and `base64` (PNG, GIF, JPEG, WebP or PDF). Sort normalized NFC paths by UTF-8 bytes. Reject links before reading from disk. Use relative paths with forward slashes, no dot components, hidden files, device names, archives, duplicate paths, case collisions or ambiguous file/directory prefixes. Hash the encoded bundle as `sha256:` followed by lowercase hex. The fixture’s digest can be verified independently with `openssl dgst -sha256 examples/skill.bundle`.

A skill needs a top-level `SKILL.md` with a valid Agent Skills name, description and body. Include references, assets and scripts as needed. The agent loads eligible text on demand. Scripts in a bundle do not run as part of sync. An instruction bundle contains only `INSTRUCTIONS.md` (up to 100,000 characters). Its text supplies defaults under mandatory system and workspace constraints. Keep instructions scoped and free of credentials.

Limits include 500 live resources per source, 500 entries including removals per manifest, 1,000,000 manifest bytes, 256 files per bundle, 512 bytes per path, 2,000,000 bytes per file, 8 MiB per encoded bundle and 32 MiB of staged content per source. Storage quotas still apply. Plans expire after 30 minutes and each source can have up to 50 pending plans. Discard abandoned plans or wait for expiry.

### Compatibility and access

The optional Agent Skills string metadata keys are `execution`, `platforms`, `requires-cli`, `requires-mcp` and `requires-tools`. Separate list values with spaces or commas. Explicit manifest values take precedence for the corresponding fields. Use `any` for portable instructions, `local` for work on the authorized computer and `remote` for services that can also be reached from a local engine. Requirements across categories must all hold. Any matching platform is sufficient. Each `anyOf` entry is an alternative group of additional requirements.

```json
{
  "execution": "any",
  "requires": {
    "anyOf": [
      {"platforms":["linux","macos"],"cli":["ledger"]},
      {"mcp":["records"],"tools":["records.read"]}
    ]
  }
}
```

Choose an endpoint explicitly for an MCP resource with named alternatives. A local stdio server needs a selected online personal computer with a compatible runner and commands enabled. Inspect the executable, arguments, platforms and environment references before connecting. Only named `local-environment` references resolve on that computer. Discovery starts the command. Inspect each tool before selecting Allow or Ask. New and changed tool definitions need fresh review. The runner verifies the tool definition again before calling it. Reconnect the chosen computer, install missing commands or refresh discovery when a dependency becomes unavailable.

For Streamable HTTP, confirm the destination and sign in with OAuth or choose the intended Vault reference for a bearer token or API key. Do not embed a secret in a URL or manifest. Review the connected account’s tools under Connections and grant the agent only the required access. Updating a server definition clears its old selection. A source cannot override platform restrictions, connector permissions or required approvals.

Personal resources default to Private. For a shared result, the agent must be directly addressed by its owner and the current audience must pass the agent, source, resource and applicable tool policies. Ask before sharing requires a preview. Trusted channels limits sharing to the selected channels. Anywhere I ask still requires the other applicable permissions. The most restrictive policy wins. Approval to call a tool and permission to share the answer are separate decisions.

An external provider needs explicit release for each skill or instruction. With an active authorized invocation it can use `get_agent_guidance`, `list_skills`, `read_skill` and `read_skill_file` through the external agent MCP. Use `available_agent_tools` for action discovery and the existing `/api/external-agents/v1/me/operations` request and status API for supported actions. Clients are responsible for following the guidance. External agents cannot operate a local stdio service through this protocol.

### Errors and recovery

Configuration errors include `error`, a short `message` and, when available, a dotted `field`. Fix `invalid_request`, `invalid_manifest`, `unsupported_version`, `invalid_skill` and `invalid_upload` before retrying. For `digest_mismatch`, compare the exact uploaded bytes. For `incomplete`, upload the remaining files. For `approval_required`, complete review. For `stale_revision`, an expired plan or a changed selection, read status and generate a fresh plan. For `conflict`, inspect names and the idempotency key. Stop on `invalid_credential`, `not_allowed` or `not_found` and verify the intended owner, source, permissions and expiry. Back off on transient service or quota errors and bound retries.

Source-managed entries are read-only. Copy an entry before editing independently. History retains up to 20 content revisions for rollback. Restoring creates a new revision subject to current access checks. Credentials and previous approvals are never restored. Preview affected agents and make any independent copies before disconnecting. Disconnect revokes publishing, retires source entries and removes bindings. Stored content is eligible for cleanup after 30 days. Independent copies and audit history remain.

For operators, `EDUCUP_CONFIGURATION_SOURCES=off` disables the feature. Keep the cleanup worker running. Verify the generated contract with `bun packages/engine/scripts/configuration-contract.ts` from the repository root, format the JSON with Biome and check the fixtures and HTTP examples before releasing a protocol change.
