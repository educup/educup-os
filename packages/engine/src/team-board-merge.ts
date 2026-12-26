import type { TeamBoardSettings } from "./team-board";

/**
 * What a task and its GitHub issue have in common, and how two versions of it become one (ADR 0325 §4). Pure: the pass
 * reads both sides, merges here and writes what each side lacks.
 *
 * `base` is what both sides last agreed on. Changed on one side, that side's value goes to the other. Changed on both,
 * descriptions wait for an explicit choice. For other scalars the workspace's value is kept: GitHub keeps its history,
 * and the workspace would not. Labels, people and criteria merge entry by entry, so two people adding one each keep
 * both.
 */
export interface BoardValues {
  title: string;
  /** Absent: longer than a task's description may be, so it is left alone on both sides. */
  description?: string;
  /** `[text, done]` of each acceptance criterion, as JSON. */
  criteria?: string;
  /** A board column's id. */
  column?: string;
  /** GitHub's id of its iteration, "" for none. Absent: the project has no sprints, or one not known here yet. */
  sprint?: string;
  /**
   * What it has in the project's own fields, "" for nothing: the chosen option by the field's id on GitHub, its due
   * date (`DUE`) and the issue it is a sub-issue of (`PARENT`). A field left out can't be compared now.
   */
  fields?: Record<string, string>;
  labels?: string[];
  /** The ids of the workspace's people. */
  people?: string[];
}

/** Kept with the link beside the values. `unassignable`: people GitHub refused as assignees of this issue. */
export type BoardBase = Partial<BoardValues> & {
  unassignable?: string[];
  /** The next pass rechecks both values before using an administrator's choice. */
  descriptionConflict?: { local: string; remote: string; choice?: string };
};

const SCALARS = ["title", "description", "criteria", "column", "sprint"] as const;
export const DUE = "due";
export const PARENT = "parent";
const LISTS = ["labels", "people"] as const;
export const DESCRIPTION_MAX = 50_000;
const LABEL_MAX = 40;
const TITLE_MAX = 256;

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v) => b.includes(v));

/** An entry both sides agreed on stays while both keep it; a new one stays if either side has it. */
export function mergeList(base: readonly string[], local: readonly string[], remote: readonly string[]) {
  return [...new Set([...local, ...remote])]
    .filter((v) => (base.includes(v) ? local.includes(v) && remote.includes(v) : true))
    .sort();
}

/** Never compared before (a board connected before this was followed): a task with none says nothing of it yet. */
const unmet = (base: string | undefined, local: string) => base === undefined && local === "";

/** What both sides agree on once these changes were taken: a field changed keeps the others. */
export const joined = (base: BoardBase, change: Partial<BoardValues>): BoardBase => ({
  ...base,
  ...change,
  ...(change.fields ? { fields: { ...base.fields, ...change.fields } } : {}),
});

/**
 * `inbound`: what the task takes from GitHub. `outbound`: what GitHub takes from the task. `writable` says whether a
 * column has a status on GitHub to be written as: one without it (a column added later, or a stage's own that GitHub
 * lacks) stays here until the card moves there.
 */
export function mergeValues(
  base: BoardBase,
  local: BoardValues,
  remote: BoardValues,
  writable: (column: string) => boolean,
) {
  const inbound: Partial<BoardValues> = {};
  const outbound: Partial<BoardValues> = {};
  const agreed: BoardBase = { ...base };
  const set = <K extends keyof BoardValues>(to: Partial<BoardValues>, key: K, value: BoardValues[K]) => {
    to[key] = value;
  };
  for (const key of SCALARS) {
    const l = local[key];
    const r = remote[key];
    if (l === undefined || r === undefined) continue;
    if (key === "description") {
      delete agreed.descriptionConflict;
      if (l !== r && l !== base.description && r !== base.description) {
        const prior = base.descriptionConflict;
        const choice = prior?.local === l && prior.remote === r ? prior.choice : undefined;
        if (choice === undefined) agreed.descriptionConflict = { local: l, remote: r };
        else {
          if (l !== choice) inbound.description = choice;
          if (r !== choice) outbound.description = choice;
        }
        continue;
      }
    }
    if (l === r) set(agreed, key, r);
    else if (l === base[key]) set(inbound, key, r);
    else if (key === "sprint" && unmet(base.sprint, l)) set(inbound, key, r);
    else if (key === "column" && !writable(l)) {
      if (r !== base[key]) set(inbound, key, r);
    } else set(outbound, key, l);
  }
  const put = (to: Partial<BoardValues>, key: string, value: string) => {
    to.fields = { ...to.fields, [key]: value };
  };
  for (const [key, l] of Object.entries(local.fields ?? {})) {
    const r = remote.fields?.[key];
    const b = base.fields?.[key];
    if (r === undefined) continue;
    if (l === r) put(agreed, key, r);
    else put(l === b || unmet(b, l) ? inbound : outbound, key, l === b || unmet(b, l) ? r : l);
  }
  for (const key of LISTS) {
    const l = local[key];
    const r = remote[key];
    if (!l || !r) continue;
    const merged = mergeList(base[key] ?? [], l, r);
    if (!same(merged, l)) set(inbound, key, merged);
    if (!same(merged, r)) set(outbound, key, merged);
    if (same(merged, l) && same(merged, r)) set(agreed, key, merged);
  }
  // GitHub stores criteria in the same body. A checklist edit must never overwrite
  // either unreviewed description while the rest of the task keeps syncing.
  if (agreed.descriptionConflict) {
    delete outbound.criteria;
    delete inbound.criteria;
    if (base.criteria === undefined) delete agreed.criteria;
    else agreed.criteria = base.criteria;
  }
  return { inbound, outbound, agreed };
}

export interface BoardIssue {
  itemId: string;
  archived: boolean;
  id: string;
  number: number;
  url: string;
  title: string;
  body: string;
  closed: boolean;
  notPlanned: boolean;
  repository: { id: string; name: string };
  /** The GitHub id of who opened it. */
  author: string | null;
  /** Null: more labels or assignees than one read returns, so they are left alone. */
  labels: string[] | null;
  assignees: { id: string; login: string }[] | null;
  /** The chosen option of each single-select field by the field's id; null when the card's values came cut short. */
  options: Record<string, string> | null;
  /** The iteration of each iteration field by the field's id; null as `options`. */
  iterations: Record<string, string> | null;
  /** The day in each date field by the field's id; null as `options`. */
  dates: Record<string, string> | null;
  /** The issue it is a sub-issue of. */
  parent: string | null;
  /** When it was closed. */
  closedAt: string | null;
  /** How many comments it has and when the newest of them changed: another one, there is something to read. */
  comments: string;
}
/** `BoardIssue.comments` of an issue without any. */
export const NO_COMMENTS = "0:";

const OPEN = "<!-- criteria -->";
const CLOSE = "<!-- /criteria -->";
const BLOCK = /\s*<!-- criteria -->\n([\s\S]*?)\n?<!-- \/criteria -->\s*/;
export const boardText = (s: string) => s.replace(/\r\n?/g, "\n").trimEnd();

export type Criterion = { id: string; text: string; done: boolean };
const criteriaKey = (list: readonly Pick<Criterion, "text" | "done">[]) =>
  JSON.stringify(list.map((c) => [c.text, c.done]));

/** An issue's body is the description, then the acceptance criteria as a checklist between two comments. */
export function issueBody(description: string, criteria: string) {
  const list = JSON.parse(criteria) as [string, boolean][];
  if (!list.length) return description;
  const lines = list.map(([line, done]) => `- [${done ? "x" : " "}] ${line.replace(/\s+/g, " ")}`);
  return [...(description ? [description, ""] : []), OPEN, ...lines, CLOSE].join("\n");
}

export function readBody(body: string) {
  const clean = boardText(body);
  const block = BLOCK.exec(clean);
  if (!block) return { description: clean, criteria: "[]" };
  const list = (block[1] ?? "").split("\n").flatMap((line) => {
    const found = /^\s*[-*] \[([ xX])\] (.+)$/.exec(line);
    return found?.[2] ? [{ text: found[2].trim().slice(0, 500), done: found[1] !== " " }] : [];
  });
  return {
    description: boardText(clean.replace(BLOCK, "\n\n")).replace(/^\n+/, ""),
    criteria: criteriaKey(list.slice(0, 50)),
  };
}

/** The checklist as the task's criteria: one that keeps its words keeps its id, and who checked it. */
export function criteriaOf(value: string, current: readonly (Criterion & { doneBy?: unknown })[]) {
  const left = [...current];
  return (JSON.parse(value) as [string, boolean][]).map(([line, done]) => {
    const at = left.findIndex((c) => oneLine(c.text) === oneLine(line));
    const kept = at >= 0 ? left.splice(at, 1)[0] : undefined;
    if (kept) return kept.done === done ? kept : { id: kept.id, text: kept.text, done };
    return { id: Bun.randomUUIDv7(), text: line, done };
  });
}
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

const labelKey = (name: string) => name.trim().toLowerCase();
/** The labels a task can hold: GitHub's longer ones stay on GitHub. */
const sharedLabels = (names: readonly string[]) =>
  [...new Set(names.map(labelKey))].filter((l) => l && l.length <= LABEL_MAX).sort();

/** What of a card is compared besides its status and sprint. */
export interface Followed {
  /** The options each single choice has, by the field's id. */
  options: ReadonlyMap<string, ReadonlySet<string>>;
  /** The date field that is the due date. */
  deadline: string | null;
  /** The issues that are tasks here: another one can't be a task's parent. */
  issues: { has: (id: string) => boolean };
}
const NOTHING: Followed = { options: new Map(), deadline: null, issues: new Set() };

/** The issue as the task would say it. */
export function valuesOfIssue(
  issue: BoardIssue,
  s: TeamBoardSettings,
  people: ReadonlyMap<string, string>,
  base: BoardBase = {},
  followed: Followed = NOTHING,
): BoardValues {
  const { description, criteria } = readBody(issue.body);
  const values: BoardValues = { title: issue.title.trim(), criteria };
  if (description.length <= DESCRIPTION_MAX) values.description = description;
  if (issue.closed && issue.notPlanned) values.column = s.status.notPlanned;
  else if (issue.options) {
    const option = issue.options[s.status.id];
    const column = option ? s.status.options[option] : s.status.empty;
    if (column) values.column = column;
  }
  if (issue.iterations && s.sprint) values.sprint = issue.iterations[s.sprint.id] ?? "";
  const { options, dates } = issue;
  if (options && dates)
    values.fields = {
      ...Object.fromEntries(
        [...followed.options].flatMap(([id, known]) => {
          const option = options[id] ?? "";
          // One made since the fields were read: left for the next pass.
          return option && !known.has(option) ? [] : [[id, option]];
        }),
      ),
      ...(followed.deadline ? { [DUE]: dates[followed.deadline] ?? "" } : {}),
      ...(!issue.parent || followed.issues.has(issue.parent) ? { [PARENT]: issue.parent ?? "" } : {}),
    };
  if (issue.labels) values.labels = sharedLabels(issue.labels);
  if (issue.assignees)
    values.people = issue.assignees
      .flatMap(({ id }) => {
        const person = people.get(id);
        return person && !base.unassignable?.includes(person) ? [person] : [];
      })
      .sort();
  return values;
}

export interface BoardTask {
  title: string;
  description: string;
  criteria: Criterion[];
  column: string;
  fields?: Record<string, string>;
  /** Absent: its sprint isn't one GitHub knows, or none are followed now. */
  sprint?: string;
  labels: string[];
  people: string[];
}

/** The task as its issue would say it. */
export function valuesOfTask(
  task: BoardTask,
  s: TeamBoardSettings,
  people: ReadonlyMap<string, string>,
  base: BoardBase = {},
): BoardValues {
  const known = new Set(people.values());
  return {
    title: task.title.slice(0, TITLE_MAX).trim(),
    description: boardText(task.description),
    criteria: criteriaKey(task.criteria.map((c) => ({ text: oneLine(c.text), done: c.done }))),
    column: task.column,
    ...(task.fields ? { fields: task.fields } : {}),
    ...(s.sprint && task.sprint !== undefined ? { sprint: task.sprint } : {}),
    labels: sharedLabels(task.labels),
    people: task.people.filter((id) => known.has(id) && !base.unassignable?.includes(id)).sort(),
  };
}

/** The whole label list to write: GitHub's own spelling, and the labels a task can't hold, stay. */
export function labelsToWrite(merged: readonly string[], remote: readonly string[]) {
  const kept = remote.filter((name) => merged.includes(labelKey(name)) || labelKey(name).length > LABEL_MAX);
  return [...kept, ...merged.filter((l) => !kept.some((name) => labelKey(name) === l))];
}

/** The whole assignee list to write: whoever isn't one of the workspace's people stays. */
export function assigneesToWrite(
  merged: readonly string[],
  remote: readonly { id: string; login: string }[],
  s: TeamBoardSettings,
  people: ReadonlyMap<string, string>,
) {
  const others = remote.filter((a) => !people.has(a.id)).map((a) => a.login);
  return [...new Set([...others, ...merged.flatMap((id) => s.people[id]?.login ?? [])])];
}
