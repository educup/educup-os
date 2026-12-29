# 0366. Scope support actions and search to the current operator

Status: accepted. Extends [0357](0357-support-desk.md), [0364](0364-support-conversation-controls.md) and [0365](0365-support-view-reuse.md).

## Context

A sender can represent multiple people. A ticket reader may need to tag a conversation without being able to change a ticket. Workspace-wide search results, counts and reports can reveal a restricted case even when its detail is protected.

## Decision

Keep the shared sender separate from the signed-in operator and the local case owner. An installation can adopt explicit operator and supervisor profiles. Check the profile, specific rights, existing grants and current queue together. A profile is a ceiling. Its name alone authorizes no new provider action. Account management still requires workspace connector management and, after enrollment, a mapped supervisor. Panel writes require their own explicit grant after enrollment. A changed policy invalidates old previews. Existing installations retain their earlier grants and optional conversation-only limit until the manager reviews the change.

Build a paged, disposable text index under the same installation, provider kind and provider record. A new version invalidates the old pages. Redacted content and collaboration stay out. Match notes only with note access. Scope facets and attribute ordering before pagination. Keep indexing off the user request path and service it through the leased point-read queue. Fetch the current channel separately from the source. Intercom macros are text templates, with substitutions limited to permitted fields and explicit confirmation before submission.

## Consequences

A partial projection can take time to fill. A missing right or provider capability leaves the corresponding operation unavailable. Migration 0588 adds search pages with cascading expiry and nullable local service fields. When reverting, use the active version to turn provider writes off and remove new settings before replacing the binary. Leave the additive migration in place.

## Routing and service time

A local owner is a person with current queue access. The Intercom team and sender remain independent. Serialize capacity checks with policy edits per installation. Use existing foreground presence together with explicit availability, optional shifts and absences. Prefer continuity with the same sole contact and queue, then the least open work, then the least recently assigned person. Exclude other provider assignees and cases pending reconciliation, external confirmation or active composition. A handoff invalidates stale action reviews but preserves a pending suggestion for the same inbound message.

Measure newly observed conversations using the team's IANA time zone. A second inbound message cannot extend a pending deadline. Count time toward resolution while an answer is due. Pause for the customer and during snoozes. Store missing history as unknown. Report only confirmed actions by actual local actor and only expose team totals, ratings and response timing to authorized supervisors. The installation can disable automatic assignment while retaining the personal queue and deadlines.
