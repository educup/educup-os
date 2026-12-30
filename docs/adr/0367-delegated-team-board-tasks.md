# 0367. Delegate changes on a shared GitHub board to an agent

Status: accepted. Amends section 5 of [0325](0325-github-team-boards.md). Personal project access still follows [0323](0323-private-project-boards.md).

## Context

A person who plans work in a private project may ask a shared agent to create a task, assign it, or update its progress. Two people can use the same agent while only one belongs to the project. GitHub attributes changes to the installed application, and the person who connected it can have broader access than either requester. The team needs to know who asked, which agent acted and whether GitHub accepted the change.

## Decision

Start with delegation off. A workspace manager enables the shared agent. A project manager selects that agent, specific private repositories and allowed actions for one connected project. Each save checks the current revision. Turning the first control off voids earlier grants, including after it is turned back on. A replaced connection requires a fresh grant. Record policy changes in the workspace audit log.

Resolve the requester from a live run triggered by a person. Require the original conversation, the right to post and address the agent there, current workspace membership, access to the task and project, an enabled agent with task write access, its repository restrictions and the two grants. A personal agent, background run, relay or unverified requester cannot use this path. Check the readers of the answer and its origins before sharing restricted project or task information. Role removal limits access even while the stored audience awaits its next refresh.

Treat creation, editing, assignment, status, sprint and closing as separate actions. Moving into a completed or canceled column requires closing permission. A delegated creation with an assignee or sprint also requires that action. Only mapped people who can see the project may be newly assigned. Preserve the board's audience. Delegation gives no power to delete, move tasks between projects, change their audience, share request attachments, change links or assign another agent. Keep direct GitHub issue and project writes out of managed destinations, including overlapping private project writes.

Save changes and the two actors together. Use the existing project event log for a creation reservation and a pending entry per task. A retry of the same request for the same normalized title and repository cannot create a second task. Keep the run, requester, agent, project, repository, current grant revision and affected fields until their changes are accounted for. An unrelated edit or unchanged form value cannot replace earlier authority. Acknowledgements identify the exact pending version so they cannot erase a newer request.

Before a delegated GitHub mutation, check the project and repository identity and privacy with GitHub, the synchronization lease and the original authority with the workspace. Refuse a revoked grant even if a role is subsequently restored. Keep pending and failed changes distinguishable in Tasks and the agent's answer. A change saved locally can still be awaiting publication. If GitHub loses the creation response, recover only a unique matching issue made by the application. An uncertain match requires review. A partially attached issue keeps its authorization until publication finishes. A refused assignment remains visible as a failure.

## Consequences

Each outstanding delegated change adds permission checks to synchronization. Requests with no valid destination stay blocked. An authorized person can replace the affected value without repeating a publication. Existing people keep their usual task workflow. Project managers can withdraw delegation without disconnecting the board or granting an agent a personal GitHub credential.
