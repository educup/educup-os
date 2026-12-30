# 0325. A GitHub project shared as the team's tasks

This amends ADR 0323, which keeps private GitHub projects as a snapshot outside the workspace's tasks, and ADR 0151 on who sees a task.

## Context

A team that plans in a private GitHub project wants one list of work: a task made here is an issue there, and the other way round. ADR 0323 rules that out for private projects, because administrators, search and agents read native tasks. The two-way engine of ADR 0315 takes public projects and repositories only. So a private board could be looked at here, never worked on.

## 1. A third way to connect

A private project can be shared as tasks (`github-team` in `project_integrations`), beside the live view and the shared snapshot, which don't change. It is an administrator's explicit choice, who also has to manage connections. They read the project and every shared repository on GitHub with their own account first: the installed app may see repositories they can't, and those are never offered.

## 2. Who sees its tasks

The connection names roles and people. Every task of the project is limited to them, wherever and by whomever it is made, and administrators see it as they see every task. That is the exception to ADR 0323 the administrator accepts by connecting, and the screen says so. Each pass sets the list again from the roles, so someone who joins a role sees the tasks and someone who leaves it loses them, their notifications and the conversations they have open. Nobody changes who sees one of these tasks by hand. A project with tasks the whole workspace sees can't be connected: connecting never narrows a task behind its reader's back.

## 3. What becomes a task

Every open issue on the project in a shared repository. Pull requests, drafts and closed issues don't. An issue that closes keeps its task. What the current sprint and the last one already closed comes in too (ADR 0326). A task deleted here leaves its issue alone and doesn't come back. An issue a task was already linked to by hand is left to that task.

## 4. What syncs, and how two versions become one

Title, description, acceptance criteria (a checklist at the end of the body), column, priority, sprint (ADR 0326), labels and assignees, both ways. Closed as completed and reopened follow the column. Closed as not planned is Canceled. The project's own priorities and fields, the due date and sub-issues sync too (ADR 0327). Comments come into the task's conversation, and a message goes to the issue when its author says so (ADR 0328).

Whose GitHub account is whose is chosen on connecting and can change afterwards, by the same administrators (`matchTeamBoard`): people join a team later, and disconnecting to add one would mean starting over. The next pass takes a new match to the tasks and issues already there. One taken back changes nobody's assignees.

The link keeps what both sides last agreed on. Changed on one side, that value goes to the other. Changed on both, the workspace's stays: GitHub keeps every earlier title, body, label and status in the issue's history and the workspace would not. Labels, people and criteria merge entry by entry. What the workspace can't hold stays on GitHub as it is: a label over 40 characters, an assignee with no person here.

Each status has a column of its own, made on connecting when there is none of its name. A column with no status waits here until the card moves on GitHub.

## 5. Writing

The connection writes as the installed app under standing consent. By default only people can change what GitHub receives. [ADR 0367](0367-delegated-team-board-tasks.md) allows a person to ask a shared agent to make selected changes in approved private repositories. Each write checks the person, the agent and the project. Assigning work to an agent alone grants no such access. A new task becomes an issue in the project's own private repository or in the one picked. Publishing to a public repository requires a person's explicit confirmation.

Creating an issue is recorded before GitHub is asked. When the answer never comes, the next pass looks for the app's issue with that title and body before making one, so a lost answer never makes two.

## 6. Passes

`runTeamBoards` runs every five seconds and does nothing until a board is due: five minutes after its last pass, or at once when a webhook or a change here wakes it. One lease per board. It reads the open issues with GitHub's own filter, then the linked ones it didn't meet, so a board of hundreds of finished cards costs a page or two. A failed pass waits longer each time and respects GitHub's own wait. One issue GitHub refuses is told on its task and doesn't stop the others.

## Consequences

- The issues' text is in the database, in the search index of who may read it, and in backups. Disconnecting keeps the tasks.
- An administrator who shouldn't read the repositories shouldn't be an administrator, or the board shouldn't be shared this way.
- It stops if whoever connected it can no longer manage connections: it is never carried on in their name. Someone else connects it again.
- Repositories added on GitHub later aren't shared until the project is connected again.

Code: `packages/engine/src/team-board.ts` (what tasks ask of a board), `team-board-merge.ts` (values and merging), `team-board-sync.ts` (passes), `team-board-connect.ts` (plan, connect, manage), `git/team-board-github.ts` (GitHub's calls), route `github-team` in `apps/server/src/routes/app/issues.ts`, `packages/client/src/api/team-board.ts` and `lib/team-board.ts` for both apps.
