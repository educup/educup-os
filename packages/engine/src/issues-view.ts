/**
 * How a person looks at Tarefas in a workspace (`organization_members.issues_view`): a board or a list, grouped by
 * stage, assignee, priority or sprint, what the panel beside them splits them by (`slice`), the order inside each
 * group (`sorts`), what the cards show, whose tasks it is over (`project`), the GitHub, assignee, priority, label and sprint filters, which finished tasks show (and whether canceled ones do), whether empty groups show, the groups
 * folded shut, and the widths the person gave the list's columns. It lives on the server so the web, the desktop app and the phone open the screen
 * the same way; the search text is never kept. `issue-views.ts` keeps it, as a named view or as the person's own. Mirrors `ISSUES_VIEW_DEFAULT` in packages/client/src/lib/issues-view.ts.
 */
export const ISSUES_LAYOUTS = ["board", "list"] as const;
export type IssuesLayout = (typeof ISSUES_LAYOUTS)[number];
export const ISSUES_GROUPS = ["stage", "assignee", "priority", "sprint"] as const;
/** One of a project's own fields (ADR 0327), by its id, in place of a group or a slice the app names. */
type FieldKey = `field:${string}`;
export const ISSUES_VIEW_FIELD = /^field:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export type IssuesGroup = (typeof ISSUES_GROUPS)[number] | FieldKey;
/** What the panel beside the tasks lists, one value to look at a time, as GitHub's "Slice by". */
export const ISSUES_SLICES = ["none", "assignee", "stage", "priority", "sprint", "label", "project"] as const;
export type IssuesSlice = (typeof ISSUES_SLICES)[number] | FieldKey;
/** `stage`: by the board's columns, the most urgent first in each. */
export const ISSUES_SORTS = ["manual", "stage", "priority", "due", "updated"] as const;
export type IssuesSort = (typeof ISSUES_SORTS)[number];
/** What a rule of the order can read, besides a project's own fields (ADR 0326, addendum). */
export const ISSUE_SORT_FIELDS = [
  "stage",
  "priority",
  "due",
  "updated",
  "assignee",
  "project",
  "sprint",
  "title",
  "number",
  "label",
] as const;
export type IssueSortField = (typeof ISSUE_SORT_FIELDS)[number] | FieldKey;
/** One rule of the order: the next one only breaks its ties. A type, for the jsonb column. */
export type IssueSort = { by: IssueSortField; desc: boolean };
/** Every field once, with more of a project's own than a list can read by. */
export const ISSUES_VIEW_MAX_SORTS = 30;
/** What `sort`, the order's one word before the rules, stands for. */
const SORT_RULES: Record<IssuesSort, readonly IssueSort[]> = {
  manual: [],
  stage: [
    { by: "stage", desc: false },
    { by: "priority", desc: true },
  ],
  priority: [{ by: "priority", desc: true }],
  due: [{ by: "due", desc: false }],
  updated: [{ by: "updated", desc: true }],
};
/** What a card can show besides its number and title. */
export const ISSUE_CARD_FIELDS = [
  "project",
  "stage",
  "assignee",
  "priority",
  "sprint",
  "due",
  "criteria",
  "pullRequest",
  "label",
  "fields",
] as const;
export type IssueCardField = (typeof ISSUE_CARD_FIELDS)[number];
export const ISSUES_VIEW_PRIORITIES = ["high", "normal", "low"] as const;
/** An assignee filter: `agent:<id>`, `person:<id>` or `none` (no assignee). */
export const ISSUES_VIEW_ASSIGNEE = /^(none|agent:[A-Za-z0-9_-]{1,100}|person:[A-Za-z0-9_-]{1,100})$/;
/** More than anyone picks by hand: a row never grows past this. */
export const ISSUES_VIEW_MAX_ASSIGNEES = 50;
/** A sprint filter: by where it is from today, `none` (no sprint), or one sprint's id. */
export const ISSUES_VIEW_SPRINT = /^(previous|current|next|none|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
export const ISSUES_VIEW_MAX_SPRINTS = 30;
/** The project a view is over: every task (""), the ones in none, or one project's, by its id. */
export const ISSUES_VIEW_NO_PROJECT = "none";
export const ISSUES_VIEW_PROJECT = /^(none|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})?$/;
/** The GitHub filter, one of `githubFilters`' (packages/client/src/lib/github-filters.ts) or none (""). */
export const ISSUES_VIEW_GITHUB = /^(provider:github|has:pr|sync:[a-z]{1,20}|repo:\S{1,200})?$/;
/** Which finished tasks show: every one, the ones touched in the last days (the apps count them), or none. */
export const ISSUES_DONE = ["all", "recent", "hidden"] as const;
export type IssuesDone = (typeof ISSUES_DONE)[number];
/** A label filter is a label as tasks hold them; a view keeps a few. */
export const ISSUES_VIEW_LABEL_MAX = 60;
export const ISSUES_VIEW_MAX_LABELS = 20;
/** A folded group: a board column's id, an assignee filter's key, a priority, a sprint's id or an option's, whatever the view is grouped by. */
export const ISSUES_VIEW_GROUP = /^[A-Za-z0-9:_-]{1,120}$/;
export const ISSUES_VIEW_MAX_COLLAPSED = 100;
/**
 * The list's columns a person can give a width, in pixels: the task's title and one per card field. `base` is the
 * width a column has until someone drags it (the title's is the least it keeps while it takes the room left over);
 * `min` and `max` are how far a drag goes. Mirrors `ISSUE_COLUMN_WIDTHS` in packages/client/src/lib/issues-view.ts.
 */
export const ISSUE_COLUMN_WIDTHS = {
  title: { base: 240, min: 200, max: 960 },
  project: { base: 120, min: 80, max: 320 },
  label: { base: 224, min: 96, max: 480 },
  priority: { base: 112, min: 72, max: 220 },
  due: { base: 104, min: 80, max: 220 },
  criteria: { base: 88, min: 72, max: 220 },
  pullRequest: { base: 116, min: 80, max: 320 },
  assignee: { base: 160, min: 120, max: 360 },
  stage: { base: 116, min: 80, max: 320 },
  sprint: { base: 112, min: 80, max: 320 },
  fields: { base: 120, min: 80, max: 360 },
} as const satisfies Record<"title" | IssueCardField, { base: number; min: number; max: number }>;
export type IssueListColumn = keyof typeof ISSUE_COLUMN_WIDTHS;
export const ISSUE_LIST_COLUMNS = Object.keys(ISSUE_COLUMN_WIDTHS) as IssueListColumn[];

/** A type, not an interface: the row's jsonb column takes it as a plain record. */
export type IssuesView = {
  layout: IssuesLayout;
  group: IssuesGroup;
  slice: IssuesSlice;
  /** The first rule's name for an app of before `sorts`, or "manual" where it had none. */
  sort: IssuesSort;
  /** The order inside each group, a rule after the other; empty: the board's own (`manual`). */
  sorts: IssueSort[];
  fields: Record<IssueCardField, boolean>;
  /** Every task (""), the ones in no project (`none`), or a project's, by its id. */
  project: string;
  /** Only the tasks this GitHub filter takes (empty: every task). */
  github: string;
  /** Only tasks with one of these assignees (empty: every task). */
  assignees: string[];
  /** The reader's own tasks too, whoever reads: on a shared view each person sees theirs. */
  assignedToMe: boolean;
  /** Only tasks with one of these priorities (empty: every task). */
  priorities: (typeof ISSUES_VIEW_PRIORITIES)[number][];
  /** Only tasks with one of these labels (empty: every task). */
  labels: string[];
  /** Only tasks in one of these sprints (empty: every task). */
  sprints: string[];
  done: IssuesDone;
  showCanceled: boolean;
  /** Groups with no task on screen take no room. */
  hideEmpty: boolean;
  /** The groups folded to their name and count. */
  collapsed: string[];
  /** The list's columns the person gave a width, in pixels; a column not named has its own. */
  widths: Partial<Record<IssueListColumn, number>>;
};

/** What someone who never changed the screen sees: today's board by stage, every field, no filter. */
export const ISSUES_VIEW_DEFAULT: IssuesView = {
  layout: "board",
  group: "stage",
  slice: "none",
  sort: "manual",
  sorts: [],
  fields: {
    project: true,
    assignee: true,
    priority: true,
    due: true,
    criteria: true,
    pullRequest: true,
    label: true,
    stage: true,
    sprint: true,
    fields: true,
  },
  project: "",
  github: "",
  assignees: [],
  assignedToMe: false,
  priorities: [],
  labels: [],
  sprints: [],
  done: "all",
  showCanceled: false,
  hideEmpty: false,
  collapsed: [],
  widths: {},
};

const pick = <T extends string>(list: readonly T[], value: unknown, fallback: T): T =>
  typeof value === "string" && (list as readonly string[]).includes(value) ? (value as T) : fallback;

const pickField = <T extends string>(list: readonly T[], value: unknown, fallback: T): T | FieldKey =>
  typeof value === "string" && ISSUES_VIEW_FIELD.test(value) ? (value as FieldKey) : pick(list, value, fallback);

const match = (shape: RegExp, value: unknown) => (typeof value === "string" && shape.test(value) ? value : "");

const record = (raw: unknown): Record<string, unknown> =>
  raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};

/** The word an app of before the rules reads the order as. */
const sortWord = (sorts: readonly IssueSort[]) => pick(ISSUES_SORTS, sorts[0]?.by, "manual");

/**
 * The order's rules, each field once. `sorts` decides unless `sort` was written without it: an app of before the rules
 * sends one word, and may send back the rules it was given beside it, which then no longer start by that word.
 * Mirrors `sortRules` in packages/client/src/lib/issue-sorts.ts.
 */
function sortsOf(view: Record<string, unknown>): IssueSort[] {
  const word = view.sort === undefined ? null : pick(ISSUES_SORTS, view.sort, "manual");
  if (!Array.isArray(view.sorts)) return [...SORT_RULES[word ?? "manual"]];
  const rules = new Map<string, IssueSort>();
  for (const raw of view.sorts) {
    const { by, desc } = record(raw);
    if (typeof by !== "string" || rules.has(by)) continue;
    if ((ISSUE_SORT_FIELDS as readonly string[]).includes(by) || ISSUES_VIEW_FIELD.test(by))
      rules.set(by, { by: by as IssueSortField, desc: desc === true });
  }
  const sorts = [...rules.values()].slice(0, ISSUES_VIEW_MAX_SORTS);
  return word === null || word === sortWord(sorts) ? sorts : [...SORT_RULES[word]];
}

/**
 * The widths a view keeps: known columns only, each a whole number of pixels held between its column's least and
 * most; anything that is not a number is dropped.
 */
function widthsOf(raw: unknown): IssuesView["widths"] {
  const given = record(raw);
  const widths: IssuesView["widths"] = {};
  for (const column of ISSUE_LIST_COLUMNS) {
    const value = given[column];
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    const { min, max } = ISSUE_COLUMN_WIDTHS[column];
    widths[column] = Math.min(max, Math.max(min, Math.round(value)));
  }
  return widths;
}

/**
 * A view from what a row (or a request) holds: known keys with known values only, each missing or unknown one at its
 * default, filters without repeats. What is stored is never trusted as is.
 */
export function issuesViewOf(raw: unknown): IssuesView {
  const v = record(raw);
  const fields = record(v.fields);
  const assignees = Array.isArray(v.assignees) ? v.assignees : [];
  const priorities = Array.isArray(v.priorities) ? v.priorities : [];
  const labels = Array.isArray(v.labels) ? v.labels : [];
  const sprints = Array.isArray(v.sprints) ? v.sprints : [];
  const collapsed = Array.isArray(v.collapsed) ? v.collapsed : [];
  const sorts = sortsOf(v);
  return {
    layout: pick(ISSUES_LAYOUTS, v.layout, ISSUES_VIEW_DEFAULT.layout),
    group: pickField(ISSUES_GROUPS, v.group, "stage"),
    slice: pickField(ISSUES_SLICES, v.slice, "none"),
    sort: sortWord(sorts),
    sorts,
    fields: Object.fromEntries(
      ISSUE_CARD_FIELDS.map((f) => [f, typeof fields[f] === "boolean" ? fields[f] : ISSUES_VIEW_DEFAULT.fields[f]]),
    ) as IssuesView["fields"],
    project: match(ISSUES_VIEW_PROJECT, v.project),
    github: match(ISSUES_VIEW_GITHUB, v.github),
    assignees: [
      ...new Set(assignees.filter((a): a is string => typeof a === "string" && ISSUES_VIEW_ASSIGNEE.test(a))),
    ].slice(0, ISSUES_VIEW_MAX_ASSIGNEES),
    assignedToMe: v.assignedToMe === true,
    priorities: ISSUES_VIEW_PRIORITIES.filter((p) => priorities.includes(p)),
    labels: [
      ...new Set(
        labels
          .filter((l): l is string => typeof l === "string")
          .map((l) => l.trim())
          .filter((l) => l.length > 0 && l.length <= ISSUES_VIEW_LABEL_MAX),
      ),
    ].slice(0, ISSUES_VIEW_MAX_LABELS),
    sprints: [
      ...new Set(sprints.filter((s): s is string => typeof s === "string" && ISSUES_VIEW_SPRINT.test(s))),
    ].slice(0, ISSUES_VIEW_MAX_SPRINTS),
    done: pick(ISSUES_DONE, v.done, ISSUES_VIEW_DEFAULT.done),
    showCanceled: typeof v.showCanceled === "boolean" ? v.showCanceled : ISSUES_VIEW_DEFAULT.showCanceled,
    hideEmpty: typeof v.hideEmpty === "boolean" ? v.hideEmpty : ISSUES_VIEW_DEFAULT.hideEmpty,
    collapsed: [
      ...new Set(collapsed.filter((g): g is string => typeof g === "string" && ISSUES_VIEW_GROUP.test(g))),
    ].slice(0, ISSUES_VIEW_MAX_COLLAPSED),
    widths: widthsOf(v.widths),
  };
}
