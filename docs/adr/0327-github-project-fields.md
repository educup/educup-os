# 0327. A GitHub project's own fields on its tasks

This amends ADR 0325 on what a shared GitHub project syncs, and ADR 0326 on how tasks are grouped and split.

## Context

ADR 0325 read a project's priorities as the workspace's three. A board with four lost the difference between its two highest, and a change here could only be written as one of them. Its other fields ("Area"), its due date and its sub-issues stayed on GitHub, and labels synced but nobody could change them here. A team that works in both places had to go to GitHub for half of a task.

## 1. The fields are the project's

`issue_fields` holds what a shared project brings, by GitHub's ids: its priority scale (`priority`), every other single choice but the status (`select`), and the labels of its shared repositories (`labels`), which are only there to pick from. Each pass makes them GitHub's as they are now. Nobody changes them here and nobody connects the project again to get them. A task keeps the option chosen in each (`issues.field_values`), and leaves them behind when it leaves the project.

A project of the workspace's own has none. Its tasks are low, normal or high.

## 2. One priority, said by its own name

An option of the scale has a `level`, which of the three it reads as: the one chosen when the project was connected, else by its name. Everything that knows only three (agents, routines, older apps, a board of several projects) reads that. A task shows the scale's own name and color, and its board groups, splits and sorts by the scale.

Choosing an option sets the level. Setting a level keeps the option when it already reads as that level, and otherwise takes the first that does, so an older app that says "high" never lowers a Maximum.

## 3. What syncs

Both ways, each on its own, with the merge of ADR 0325:

- The option in every field, and none.
- The due date, with the project's date field of that name (Deadline, Due date), or its only date field.
- What a task is a sub-task of, with GitHub's sub-issues. A parent that is no task here is left alone. A task made here under another waits for the parent's issue. GitHub refuses a tree too deep, and that is told on the task without stopping the board.

A link that never recorded one of these takes GitHub's value when the task has none, as with sprints. A field, or a list of options, that GitHub stops answering is forgotten and never written as empty.

A sub-task is in its parent's project and seen by the same people.

## 4. Changing them

The web and the phone change every one of them, and labels and sub-tasks in any project: a label is picked from GitHub's and the tasks' own or made as it is typed, a sub-task is added by its title. In a project shared from GitHub only people change them (ADR 0325 §5).

A view groups or splits by one of these fields as `field:<id>`.

## 5. Its colors (2026-12-22)

A stage, a priority, a label and a field's value are drawn as chips in the colors GitHub gives them, in the list, on the board and on the phone. Each pass also keeps the color of the project's status options, as the field `status` of `issue_fields`, by the board column each one is. Its options are never a task's values: a task's status is its column. The apps get them as `columnColors`, apart from `fields`, so an app from before them never offers the status as one more field. Two projects can color the same column differently: a task takes its own project's, and a heading over tasks of several takes the first project's.

Without a GitHub project a stage has a color of its own (to do blue, in progress yellow, in review green, done purple, canceled gray), and high and low priorities theirs. A label only written here is gray.

GitHub's colors are a light and a dark of each. Ours come from one color: the chip's words are moved toward black or white until they read on its fill (4.5:1), whatever the color a label was given.

## Consequences

- Each pass reads the repositories' labels too, one more call.
- Text, number and multiple-choice fields stay on GitHub.
- A label made here is written in small letters, as every label of a task is. One GitHub already has keeps its spelling.

Code: `packages/engine/src/issue-fields.ts` (`statusColors`), `packages/client/src/lib/task-colors.ts`, `packages/ui/src/chip-tones.ts`, `followFields` and `writeFields` in `team-board-sync.ts`, `packages/client/src/lib/issue-fields.ts`, web `IssueFields.tsx`, phone `pick-fields.tsx` and `LabelsPick` in `TaskPickScreen.tsx`.
