# 0333. Named views of Tasks

- Status: Accepted
- Date: 2026-12-24
- Code: `packages/engine/src/issue-views.ts`, `packages/db/src/schema/work.ts`,
  `apps/server/src/routes/app/issue-views.ts`, `packages/client/src/api/issue-views.ts`,
  `packages/client/src/lib/issue-views.ts`, `apps/web/src/pages/IssueViewTabs.tsx`,
  `apps/mobile/src/features/issues/IssueViews.tsx`

## Context

Each person had one way of looking at Tasks in a workspace (`organization_members.issues_view`). Going from a board by
stage to a list by sprint lost the first one, and nobody could show a colleague the board they were looking at.

## Decision

1. **A named view is a tab**: a name and a whole configuration (`issue_views`). It belongs to one place, every task or one
   project's board, and shows only there. The tasks with no project are not a place of their own and have no tabs.
2. **It is the workspace's, or one person's own.** Whoever may create tasks (`post`) makes, changes, moves and deletes a
   shared one. A private one exists for its owner alone: to anyone else, administrators included, it answers as one that
   isn't there. A shared view of a project shared from GitHub (ADR 0325) is seen by who that project is shared with.
3. **What a person changes on a view is theirs until they save it** (`issue_view_states`, one row per person and view).
   Only the parts that differ from the saved view are kept, so what a colleague saves in another part still reaches them,
   and a change taken back by hand is no change. Folded groups and column widths are always each person's: they are never
   a change to a view and never saved in it.
4. **The configuration is opaque here.** `issuesViewOf` and the schema of `me/issues-view` are the only ones who know its
   parts. A part added there is carried, compared and saved with no change to the views. The order is the one exception:
   it is written twice, as `sorts` and as the word older apps read (`sort`, ADR 0326), so a change to it keeps both. With
   one of them alone, what a colleague saves next could undo it.
5. **The unnamed view stays**, first among the tabs and exactly as it was, and is what opens for who never made one.
6. **The open view is in the address** (`?view=<id>`, `mine` for the unnamed one), and the last one opened in each place
   opens there next time, on any device. An address that names a view that is gone, or was never the reader's, opens
   their own, with no error. Opening another view ends a selection of several tasks.
7. **`issue.views` says only that something changed**, on the workspace's topic for a shared view and on its owner's for a
   private one. Each app reads again what its person may see.

## Consequences

- A place holds up to 50 shared views, and each person up to 50 of their own there. They are counted apart, since one
  count would tell of views the person can't see.
- A shared view made private leaves everyone else's tabs, with what they had changed on it.
- A tab moves halfway between its new neighbours. Where no number is left between them, the place is numbered again.
- Views aren't copied from GitHub Projects nor sent there, and agents have no tools for them.
