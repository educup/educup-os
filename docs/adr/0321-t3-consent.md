# 0321. Select the T3 reverse connection during consent

Accepted. Extends [0294](0294-t3-code.md).

A public OAuth client identifier and PKCE do not prove that two sign-ins came from the same installation. A fresh authorization therefore starts with bridge access unchecked. The bridge owner can explicitly select the existing agent's bridge when granting access. Settings still supports manual linking and unlinking.

The consent choice identifies one authorization request, owner, workspace, agent, bridge generation, project, thread and selection revision. A selection or unlink rotates the revision, including an unlink that returns the bridge to its initial state. A stale choice cannot overwrite a later one. The digest is a comparison value. It carries no authority.

Redemption consumes the request, validates PKCE, checks the current grant generation and permissions, locks the binding, issues the family and selects it in one transaction. Denial, abandonment or failed validation leaves the previous selection intact. The first identity check verifies the selected family as usual. Refresh preserves the family. Replacement creates a fresh link, so existing invocation proofs never silently transfer. Revocation still invalidates access at read and delivery time.
