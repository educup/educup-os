import type {
  FieldOption,
  Issue,
  IssueFieldValue,
  IssuePriority,
  IssuesView,
  ProjectField,
  ProjectSprints,
} from "../api/types";
import { nameOrder } from "./order";

/** The name a group, a slice or a value of one of a project's own fields goes by. */
export const fieldKey = (id: string): `field:${string}` => `field:${id}`;
export const fieldOfKey = (key: string) => (key.startsWith("field:") ? key.slice("field:".length) : null);

/** The scale a project's tasks have in place of low, normal and high, if it has one of its own. */
export const priorityScale = (fields: readonly ProjectField[] | undefined) =>
  fields?.find((f) => f.kind === "priority");
export const selectFields = (fields: readonly ProjectField[] | undefined) =>
  (fields ?? []).filter((f) => f.kind === "select");

/** A task's own priority, by its project's name for it; null where the project has no scale, or nothing is chosen. */
export const ownPriority = (issue: Pick<Issue, "fields">) =>
  issue.fields?.find((f) => f.kind === "priority")?.value ?? null;

const LEVEL: Record<IssuePriority, number> = { high: 0, normal: 1, low: 2 };
/**
 * How urgent, the least first. Inside one level a scale's later options come first: GitHub lists them from the least
 * urgent ("Low, Medium, High, Maximum") or the other way round, which its levels tell.
 */
export function optionRank(scale: Pick<ProjectField, "options">, id: string) {
  const at = scale.options.findIndex((o) => o.id === id);
  const levels = scale.options.map((o) => LEVEL[o.level ?? "normal"]);
  const rising = (levels[0] ?? 0) >= (levels.at(-1) ?? 0);
  return rising ? scale.options.length - 1 - at : at;
}
/** The scale from the most to the least urgent, as the workspace's own three go. */
export const byUrgency = (scale: Pick<ProjectField, "options">) =>
  [...scale.options].sort((a, b) => optionRank(scale, a.id) - optionRank(scale, b.id));

/** Every scale's options by id, with how urgent each is, for sorting tasks of several projects together. */
export function urgencies(projects: readonly ProjectSprints[]) {
  const ranks = new Map<string, number>();
  for (const p of projects) {
    const scale = priorityScale(p.fields);
    for (const o of scale?.options ?? [])
      ranks.set(o.id, LEVEL[o.level ?? "normal"] + optionRank(scale as ProjectField, o.id) / 100);
  }
  return ranks;
}
export const urgencyOf = (issue: Pick<Issue, "priority" | "fields">, ranks: ReadonlyMap<string, number>) =>
  ranks.get(ownPriority(issue)?.id ?? "") ?? LEVEL[issue.priority] + (issue.fields?.length ? 0.99 : 0);

/** The option a level is chosen as, as the server does: the first that reads as it. */
export const optionOfLevel = (scale: Pick<ProjectField, "options"> | undefined, level: IssuePriority) =>
  scale?.options.find((o) => o.level === level);

/** A task's fields and priority once changed, before the server answers (mirror of `fieldChange`, in the engine). */
export function withFields(
  issue: Pick<Issue, "fields" | "priority">,
  fields: readonly ProjectField[] | undefined,
  chosen: Record<string, string | null> | undefined,
  priority?: IssuePriority,
): Pick<Issue, "fields" | "priority"> {
  let level = priority ?? issue.priority;
  let own = [...(issue.fields ?? [])];
  const put = (field: ProjectField, value: FieldOption | undefined) => {
    own = own.filter((v) => v.id !== field.id);
    if (value && field.kind !== "labels") own.push({ id: field.id, kind: field.kind, name: field.name, value });
  };
  for (const field of fields ?? []) {
    const id = chosen?.[field.id];
    if (id === undefined) continue;
    const value = field.options.find((o) => o.id === id);
    put(field, value);
    if (field.kind === "priority") level = value?.level ?? "normal";
  }
  const scale = priorityScale(fields);
  if (
    scale &&
    priority &&
    chosen?.[scale.id] === undefined &&
    own.find((v) => v.id === scale.id)?.value.level !== priority
  )
    put(scale, optionOfLevel(scale, priority));
  const order = (v: IssueFieldValue) => fields?.findIndex((f) => f.id === v.id) ?? 0;
  return { priority: level, fields: own.sort((a, b) => order(a) - order(b)) };
}

/** What a task has in the field a view groups or splits by: an option's id, or `none`. */
export const fieldValueOf = (issue: Pick<Issue, "fields">, key: IssuesView["group"] | IssuesView["slice"]) =>
  issue.fields?.find((f) => f.id === fieldOfKey(key))?.value.id ?? "none";

/** The labels a task can take: the project's on GitHub, and every one these tasks have, by name. */
export function labelChoices(fields: readonly ProjectField[] | undefined, issues: readonly Pick<Issue, "labels">[]) {
  const known = new Map<string, { name: string; color?: string }>();
  for (const o of fields?.find((f) => f.kind === "labels")?.options ?? [])
    known.set(o.id, { name: o.name, color: o.color });
  for (const l of issues.flatMap((i) => i.labels))
    if (!known.has(l.toLowerCase())) known.set(l.toLowerCase(), { name: l });
  return [...known].map(([id, l]) => ({ id, ...l })).sort((a, b) => nameOrder()(a.name, b.name));
}
/** A label as a task keeps it (mirror of `cleanLabels`, packages/engine/src/issues.ts). */
export const LABEL_MAX = 40;
export const labelOf = (text: string) => text.trim().toLowerCase().slice(0, LABEL_MAX).trim();
/** As many as a task holds. */
export const LABELS_MAX = 20;
