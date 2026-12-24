import type { TFunction } from "i18next";
import type {
  Actor,
  Issue,
  IssueColumn,
  IssueSort,
  IssueSortField,
  IssuesView,
  ProjectField,
  ProjectSprints,
} from "../api/types";
import { fieldKey, fieldOfKey, ownPriority, priorityScale, urgencies, urgencyOf } from "./issue-fields";
import { STATUSES } from "./issues";
import { nameOrder } from "./order";

/** What a rule of the order can read, besides a project's own fields (mirror of packages/engine/src/issues-view.ts). */
export const ISSUE_SORT_FIELDS: readonly Exclude<IssueSortField, `field:${string}`>[] = [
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
];

/** A field's rule as it is first chosen: the most urgent, the last changed, else the first or soonest first. */
export const naturalSort = (by: IssueSortField): IssueSort => ({ by, desc: by === "priority" || by === "updated" });

/** What `sort`, the order's one word before the rules, stands for. */
const SORT_RULES: Record<IssuesView["sort"], readonly IssueSort[]> = {
  manual: [],
  stage: [naturalSort("stage"), naturalSort("priority")],
  priority: [naturalSort("priority")],
  due: [naturalSort("due")],
  updated: [naturalSort("updated")],
};

/** The word an app of before the rules reads the order as: its first rule's, or `manual` where it had none. */
export function sortWord(sorts: readonly IssueSort[]): IssuesView["sort"] {
  const by = sorts[0]?.by;
  return by && Object.hasOwn(SORT_RULES, by) ? (by as IssuesView["sort"]) : "manual";
}

/**
 * A view's rules. A `sort` that isn't the first rule's word was written by an app of before them, so it decides, as it
 * does alone (mirror of `sortsOf`, packages/engine/src/issues-view.ts).
 */
export function sortRules(view: Partial<Pick<IssuesView, "sort" | "sorts">>): IssueSort[] {
  const { sort, sorts } = view;
  return sorts && (!sort || sort === sortWord(sorts)) ? sorts : [...SORT_RULES[sort ?? "manual"]];
}

/**
 * The rules after a press on a field's name: ordered by it alone, then the other way round, then not at all. `add`
 * (Shift): the same for that field among the others, a new one after them.
 */
export function pressSort(sorts: readonly IssueSort[], by: IssueSortField, add: boolean): IssueSort[] {
  const first = naturalSort(by);
  const now = sorts.find((s) => s.by === by);
  if (!now) return add ? [...sorts, first] : [first];
  if (!add && sorts.length > 1) return [first];
  return now.desc === first.desc
    ? sorts.map((s) => (s === now ? { by, desc: !s.desc } : s))
    : sorts.filter((s) => s !== now);
}

/** The rules with their first one by `by`, as a phone chooses it: the others stay after it, `manual` takes them all out. */
export const withFirstSort = (sorts: readonly IssueSort[], by: IssueSortField | "manual"): IssueSort[] =>
  by === "manual" ? [] : [naturalSort(by), ...sorts.slice(1).filter((s) => s.by !== by)];

/** What a rule can still be by: each field once, sprints only where some project has them (`sprints`). */
export const freeSorts = (sorts: readonly IssueSort[], sprints: boolean, fields: readonly ProjectField[]) =>
  [...ISSUE_SORT_FIELDS.filter((by) => by !== "sprint" || sprints), ...fields.map((f) => fieldKey(f.id))].filter(
    (by) => !sorts.some((s) => s.by === by),
  );

/** A field's name in the order. One of another project's goes by the name such fields have, and stays in the order. */
export function sortName(t: TFunction, by: IssueSortField, fields: readonly ProjectField[]): string {
  switch (by) {
    case "stage":
    case "priority":
    case "due":
    case "updated":
      return t(`issues.display.order.${by}`);
    case "assignee":
    case "project":
    case "sprint":
    case "label":
      return t(`issues.display.slices.${by}`);
    case "title":
      return t("issues.form.title");
    case "number":
      return t("live.sheet.formats.number");
    default:
      return fields.find((f) => f.id === fieldOfKey(by))?.name ?? t("issues.display.field.fields");
  }
}
export const sortDirection = (t: TFunction, rule: IssueSort) =>
  t(rule.desc ? "issues.display.order.desc" : "issues.display.order.asc");

/** What the rules need to know of the board to read a task. */
export interface SortReads {
  /** Its column's place on the board. */
  place: (issue: Issue) => number;
  /** How urgent, the most the largest; null where its project has a scale and nothing is chosen in it. */
  urgency: (issue: Issue) => number | null;
  /** The place of its option in one of its project's own fields. */
  option: (issue: Issue, field: string) => number | null;
  name: (actor: Actor) => string;
  /** Two names in the reader's language. */
  compare: (a: string, b: string) => number;
}

export function sortReads({
  columns,
  projects,
  name,
  locale,
}: {
  columns: readonly IssueColumn[];
  projects: readonly ProjectSprints[];
  name: SortReads["name"];
  locale?: string;
}): SortReads {
  const board = STATUSES.flatMap((stage) =>
    columns.filter((c) => c.stage === stage).sort((a, b) => a.position - b.position),
  );
  const at = new Map(board.map((c, k) => [c.id, k]));
  const first = (status: Issue["status"]) => {
    const k = board.findIndex((c) => c.stage === status);
    return k < 0 ? STATUSES.indexOf(status) : k;
  };
  const ranks = urgencies(projects);
  const scaled = new Set(projects.filter((p) => priorityScale(p.fields)).map((p) => p.projectId));
  const options = new Map(
    projects.flatMap((p) => p.fields ?? []).flatMap((f) => f.options.map((o, k) => [`${f.id}:${o.id}`, k])),
  );
  return {
    place: (i) => at.get(i.columnId ?? "") ?? first(i.status),
    urgency: (i) => (scaled.has(i.project?.id ?? "") && !ownPriority(i) ? null : -urgencyOf(i, ranks)),
    option: (i, field) => options.get(`${field}:${i.fields?.find((f) => f.id === field)?.value.id}`) ?? null,
    name,
    compare: nameOrder(locale, { numeric: true }),
  };
}

type Value = number | string | null;
const moment = (iso: string | null | undefined) => (iso ? Date.parse(iso) : null);

function readOf(issue: Issue, by: IssueSortField, reads: SortReads): Value {
  switch (by) {
    case "stage":
      return reads.place(issue);
    case "priority":
      return reads.urgency(issue);
    case "due":
      return moment(issue.dueDate);
    case "updated":
      return moment(issue.updatedAt);
    case "assignee":
      return issue.assignees[0] ? reads.name(issue.assignees[0]) : null;
    case "project":
      return issue.project?.name ?? null;
    case "sprint":
      return moment(issue.sprint?.startDate);
    case "title":
      return issue.title;
    case "number":
      return issue.number;
    case "label":
      return issue.labels[0] ?? null;
    default:
      return reads.option(issue, fieldOfKey(by) ?? "");
  }
}

/**
 * A group's tasks by the view's rules: the first decides, the next breaks its ties, and what still ties keeps the order
 * it came in (the board's own, as with no rule). A task with nothing in a field goes last in either direction.
 */
export function sortIssues(list: Issue[], sorts: readonly IssueSort[], reads: SortReads): Issue[] {
  if (sorts.length === 0) return list;
  // Read once a task, not at each comparison.
  const rows = list.map((issue) => ({ issue, values: sorts.map((s) => readOf(issue, s.by, reads)) }));
  rows.sort((a, b) => {
    for (const [k, { desc }] of sorts.entries()) {
      const x = a.values[k] ?? null;
      const y = b.values[k] ?? null;
      if (x === y) continue;
      if (x === null) return 1;
      if (y === null) return -1;
      const order = typeof x === "string" ? reads.compare(x, String(y)) : x - Number(y);
      if (order !== 0) return desc ? -order : order;
    }
    return 0;
  });
  return rows.map((r) => r.issue);
}
