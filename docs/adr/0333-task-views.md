# 0333. Named views of Tasks

- Status: Accepted
- Date: 2026-12-24, addendum the same day (one list of views, the project in each)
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

## Addendum, 2026-12-24: a view holds its project, and "My view" is one like the others

A view belonged to one place, so choosing a project in a new view made its own tab disappear. That is no way to read
"a view": its project is a filter as the others are. This replaces points 1, 5 and 6 and the limits above.

1. **One list of tabs, the same over any project.** The project (`project`: every task, the ones in none, or one's id)
   and the GitHub filter (`github`) are parts of the configuration: choosing one is a change to the open view, to save or
   discard. The words searched for, and My tasks or Team tasks, are not. The project of a saved view stays in
   `issue_views.project_id`, which decides who sees the view and is where a view of before reads its own.
2. **"My view" has the same menu**: a name of its person's own, a copy, its place among the tabs, Save and Discard. It is
   always private and has no Delete, since it is what opens when nothing else can. It stays in
   `organization_members.issues_view`: the parts as the person has them now at its top, as before, and under `own` its
   name, its place, the last view opened and, only while it differs, the saved configuration. Nobody has anything to save
   the day this ships.
3. **An older app writes `me/issues-view` with no way to save it after.** What it changed is saved at once. What was
   changed elsewhere and still waits, waits. An app that sends a view with no project or GitHub filter changes neither, and
   one that names the project beside the view (`projectId`) means the one on its screen.
4. **The address says the view and its project** (`?view=`, `?project=`, `all` for every task where the view has another).
   Its project wins on screen, so a link shows what it names, and it is a change the person keeps only once they choose
   one. Each choice is a page: Back takes it back, in the view too. An address with a view alone opens it over its own
   project. One with a project alone opens the view of that project opened last, or the person's own over it.
5. **A project deleted leaves its views, over every task**, as it leaves its tasks. The shared views of a project only
   some people see (ADR 0325) go with it, since staying would show them and their names to everyone. A private one stays
   its owner's.
6. **A shared tab moves for everyone, "My view" for its person.** A shared one that passes it on someone's screen moves
   only that person's own.

Consequences: a person sees up to 100 shared views and keeps up to 100 of their own, counted over the ones they see, so a
refusal tells of no other. Views of before keep their numbers, which each place counted from one, so they start
interleaved. The phone's own screen, with "My view" open, keeps its layout, its groups and its filters on the phone as it
did, and takes the project, the GitHub filter and the order from the view.

The banner that said how a project syncs with GitHub is a small button before the projects' chip: the mark with the state
in its corner, by its shape and its color, in full in its name and its tip, and the rest behind a press. Who may connect a
project has the button's room there with no project chosen, so choosing one moves nothing.

## Addendum, 2026-12-24: the views are the only tabs, and "Assigned to me" is a filter

Over the views stood three more tabs: My tasks, Team tasks and Agent missions. The first two were a filter by another
name, asked for again on every visit and never part of a view, and the third left for another page.

1. **The three tabs are gone.** Tasks opens on its views, "My view" being every task until its person filters it.
2. **"Assigned to me" is a part of the view** (`assignedToMe`), one more of its assignees: the tasks of whoever reads it.
   On a shared view each person sees their own. It is stored apart from `assignees`, whose keys name one person, so an
   older app that doesn't know it shows the view's other filters and leaves it as it is. A person can still be picked by
   name, oneself too: on a view everyone sees that is another filter.
3. **A person's own tasks are read apart too** while it is on: the list of tasks stops at the latest ones, and theirs may
   be older.
4. **Home's links to my tasks and to what is due today keep `?scope=mine`**, a filter of that visit and never a change to
   the view. It shows as the same chip, which takes it off, and opening a view leaves it.
5. **The missions have a page of their own** (`/missions`) and a tool in the sidebar, beside the tasks, to move or put in
   More as the others. A link to their old tab in Threads goes on to it.
6. **On the phone, whose tasks they are is the view's own**, "My view" included, as its project is. Missions are a row of
   More and of You.
