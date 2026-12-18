# 0320. Workspace moderation

Accepted

People may report a message they can read or another workspace member. A report carries a reason and references the original message. Only workspace administrators and owners review the oldest 100 outstanding reports. Resolving a report removes it from the queue. The audit does not copy the reason or message text. The review panel only previews messages the reviewer can access and excludes confidential text. In a private conversation an administrator outside the conversation can act on a reported member based on the explanation, but cannot inspect or delete the private message. Administrators should check the queue regularly and follow up on urgent reports through the published support contact.

Blocking a person is private to the blocker and scoped to one workspace. Either direction prevents new direct contact, including in an existing conversation. Reading history and participating in shared channels remain possible. Removing one block does not remove the other person's block.

Suspension retains membership and roles. It prevents workspace access and rejoining until an administrator restores access. Revocation closes existing connections. The action cannot target the acting administrator, owners or administrators. Removing a reported message uses the regular deletion transaction and its attachment cleanup.

A workspace reset (ADR 0201) keeps blocks and suspensions with the members they protect or restrict. It erases pending reports with workspace content because their reasons may quote private messages. Existing deletion holds also prevent reset.
