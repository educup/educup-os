# 0366. Scope support actions and search to the current operator

Status: accepted. Extends [0357](0357-support-desk.md), [0364](0364-support-conversation-controls.md) and [0365](0365-support-view-reuse.md).

## Context

A sender can represent multiple people. A ticket reader may need to tag a conversation without being able to change a ticket. Workspace-wide search results, counts and reports can reveal a restricted case even when its detail is protected.

## Decision

Keep the shared sender separate from the signed-in operator and the local case owner. An installation can adopt explicit operator and supervisor profiles. Check the profile, specific rights, existing grants and current queue together. A profile is a ceiling. Its name alone authorizes no new provider action. Account management still requires workspace connector management and, after enrollment, a mapped supervisor. Panel writes require their own explicit grant after enrollment. A changed policy invalidates old previews. Existing installations retain their earlier grants and optional conversation-only limit until the manager reviews the change.

Build a paged, disposable text index under the same installation, provider kind and provider record. A new version invalidates the old pages. Redacted content and collaboration stay out. Match notes only with note access. Scope facets and attribute ordering before pagination. Keep indexing off the user request path and service it through the leased point-read queue. Fetch the current channel separately from the source. Intercom macros are text templates, with substitutions limited to permitted fields and explicit confirmation before submission.

## Consequences

A partial projection can take time to fill. A missing right or provider capability leaves the corresponding operation unavailable. Migration 0588 adds search pages with cascading expiry and nullable local service fields. When reverting, use the active version to turn provider writes off and remove new settings before replacing the binary. Leave the additive migration in place.
