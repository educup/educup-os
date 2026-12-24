# 0326. Sprints and a panel that splits the tasks

This amends ADR 0325 on what a shared GitHub project syncs and ADR 0171 on what a project holds.

## Context

Teams that plan in GitHub Projects look at their work one way: grouped by sprint, sliced by assignee, sorted by status and then priority, over the last sprint, the current one and the next. The workspace had no sprint, so a project shared from GitHub lost the field its team plans with, and its filters could narrow the tasks but never say how many each person has.

## 1. A sprint is a project's

`issue_sprints` holds a name, a first day and a number of days, for one project. Each project has its own current sprint, as each GitHub project has its own iteration field. A task has one sprint at most, one of its project's, and leaves it with the project. Which sprint is previous, current or next is read from today's date and never stored: a break between two sprints has no current one.

A project's own sprints are edited together and saved whole, the way GitHub's settings do. They never overlap. Whoever may create tasks may change them, as with projects and columns.

## 2. In a project shared from GitHub

The sprints are the project's iterations, finished ones too. Each pass reads the field first and makes ours the same by GitHub's id: a rename, new dates, a new one or one taken out. Nobody changes them here. GitHub's API replaces the whole list in one write, and a list that is short by one empties the cards that were in it, so this app never writes it and links to the project's settings.

Which sprint a task is in syncs both ways, with the same three-way merge as its other values. Three cases never empty a card on GitHub:

- A board connected before sprints were followed. A link that never recorded a sprint takes GitHub's when the task has none.
- An iteration GitHub no longer lists. Its tasks lose it, and their links forget it, so a list that comes back whole brings it back.
- A project whose iteration field is gone. Sprints stop being followed and everything else goes on.

A new task's issue joins the current sprint, except from a backlog column or when whoever made it chose another one or none.

Closed issues of the current sprint and the one before it become tasks too, when their card is in a finished column, dated when they closed. ADR 0325 took only open ones, which left a sprint without what it had already done. Older ones still don't.

## 3. How the tasks are looked at

The view each person keeps (`issues_view`) gains a sprint group, a sprint filter (`previous`, `current`, `next`, none, or one by id), an order by stage and then priority, the stage and the sprint among what a task shows, and `slice`: the field a panel beside the tasks lists. The panel counts the tasks the filters leave, so a task two people have counts for both, and shows one value at a time. The value picked is the page's, in its address, and is not kept. The stage and the sprint aren't repeated on a task whose group already says them.

A sprint's menu moves its unfinished tasks to another one. The finished ones stay: they are what the sprint did.

The phone picks whose tasks to look at from a list with the same counts, filters by sprint, groups its list by sprint and changes a task's sprint. A project's own sprints are edited on the web, as columns are.

## 4. Agents

`list_issues`, `create_issue` and `update_issue` take a sprint by its name or as "current", "next" or "previous". In a project shared from GitHub only people write (ADR 0325 §5), its sprint included, and a refused name never lists the ones there are.

## Consequences

- One more read of GitHub in each pass (the project's fields), and one more page for what the two sprints finished.
- A sprint has no goal, capacity or report. Moving what is left to the next one is a person's press, as on GitHub.
- Public projects synced with ADR 0315 keep showing their iteration as before: they don't fill these sprints.

Code: `packages/engine/src/issue-sprints.ts`, `followSprints` in `team-board-sync.ts`, `packages/client/src/lib/sprints.ts` and `issues-view.ts`, web `IssueSprints.tsx` and `IssueSlice.tsx`, phone `IssuesScreen.tsx` and `pick-sprint.ts`.

## Addendum (2026-12-24): an order of several fields

The view of §3 had one order, by one of five words. It now holds `sorts`, a list of rules, each a field and a direction: the first decides, the next breaks its ties, and what still ties keeps the board's own order. A rule reads the stage, the priority, the due date, the last change, the first assignee, the project, the sprint, the title, the number, the first label or one of a project's own fields (`field:<id>`, by the order of its options). Each field is there once. A task with nothing in a field is last in either direction. No rule is the board's manual order, the only one in which a drag inside a group sets a place.

`sort` stays for the apps already installed, written with the first rule's word, or `manual` when it has none. `sorts` decides while its first rule is the one `sort` names. A `sort` that names another was written by an app from before the rules, which may send back the `sorts` it was given beside its own choice, so that word replaces them, as it does alone. Nothing is migrated: the view is checked as it is read, all of it in `issuesViewOf`.

On the web a press on a column's name orders by it, another turns it round and a third goes back to manual. With Shift it does the same as one more rule. The phone follows every rule and changes the first one.

Code: `packages/client/src/lib/issue-sorts.ts`, web `IssueSort.tsx`, phone `IssuesScreen.tsx`.
