# 0355. Publishing agent configuration without transferring authority

- Status: Accepted
- Date: 2026-12-27
- Contract and recovery: [publisher guide](../configuration-sources/README.md)
- Implementation: [engine](../../packages/engine/src/configuration/) and [runner](../../apps/server/runner/configuration-mcp.ts)

## Context

People maintain reusable instructions, skills and MCP definitions in repositories that the service should never have to read. Authorizing a publisher to change content can otherwise give it access to a computer, an existing secret or an agent speaking in a shared channel. A publisher also has to recover from a lost response without publishing another copy or replacing intervening work.

## Decision

A source belongs to one workspace and an owner. The default scope is personal. A separately revocable credential names the source, issuer and writable kinds. The service accepts explicit manifests and byte bundles. It has no checkout, repository URL requirement or polling credential. Manual skills keep their existing installation path.

A resource is keyed by source, kind and stable external identifier. Renames preserve bindings. A plan records the base revision, validated content hashes, removals and required review. Uploads are staged and expire. Apply serializes changes against that revision, checks approval and records the result for retries. An independent copy has its own identity. Rolling back appends a revision, with permissions evaluated again. Cleanup deletes owned bytes after the database change.

The owner controls inheritance, per-agent overrides, selected computer, credentials and sharing. Publishing cannot set these. A service definition is inert until reviewed. At runtime, the engine checks current membership, current audience, provider disclosure, binding and effective tool digest. An approved command runs on the selected computer only. Environment references resolve there. Remote credentials use the existing connection or Vault. External agents receive authorized context on demand within an active invocation. A shared read also constrains subsequent delivery.

## Consequences

A disconnected computer leaves the catalog readable. It makes dependent tools and skills unavailable until compatibility can be established. Tool changes can require another decision. The extra checks cost a round trip for discovery and require a compatible runner. A failed or expired plan can be rebuilt from the source. Turning the feature off stops use while preserving the records and cleanup path. Repository history, continuous two-way editing and secret distribution remain outside the protocol.
