import type { PrivateDetails, PrivateWrite } from "@agenteschat/live/github";

export type Field = PrivateDetails["fields"][number];
type Option = { id: string; name: string };
export type Draft = {
  kind: PrivateWrite["change"]["kind"] | "title";
  field?: Field;
  destination?: Option;
  title: string;
  value: string;
  selected: string[];
  filter: string;
  limit: number;
  review: boolean;
  source?: PrivateDetails;
};
export const blank = { title: "", value: "", selected: [], filter: "", limit: 20, review: false };
function fieldValue(field: Field, raw: string) {
  if (!raw) return null;
  if (field.type === "NUMBER")
    return /^-?(?:\d+\.?\d*|\.\d+)$/.test(raw) && Number.isFinite(Number(raw)) ? Number(raw) : undefined;
  if (field.type === "DATE")
    return /^\d{4}-\d{2}-\d{2}$/.test(raw) &&
      Number.isFinite(Date.parse(raw)) &&
      new Date(raw).toISOString().startsWith(raw)
      ? raw
      : undefined;
  if (field.type === "SINGLE_SELECT") return field.options.some((o) => o.id === raw) ? raw : undefined;
  return raw.length <= 1024 ? raw : undefined;
}

export function proposal(
  d: Draft,
  destinations: Option[],
): PrivateWrite["change"] | { kind: "title"; before: string; value: string } | undefined {
  const { kind, source, field, value, selected } = d;
  if (kind === "create") {
    const repo = destinations.find((r) => r.id === d.destination?.id && r.name === d.destination.name);
    const title = d.title.trim();
    if (repo && title && title.length <= 256 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(title) && value.length <= 65536)
      return { kind, repository: repo.name, repositoryId: repo.id, title, body: value };
    return;
  }
  if (!source?.editable) return;
  if (kind === "title")
    return value.trim() &&
      value.trim() !== source.title &&
      value.trim().length <= 256 &&
      !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value.trim())
      ? { kind, before: source.title, value: value.trim() }
      : undefined;
  if (kind === "comment") return value.trim() && value.length <= 65536 ? { kind, value: value.trim() } : undefined;
  if (kind === "body")
    return value !== source.body && value.length <= 65536 ? { kind, before: source.body, value } : undefined;
  if (kind === "field") {
    if (!field) return;
    const next = fieldValue(field, value);
    if (next !== undefined && next !== field.value)
      return { kind, fieldId: field.id, before: field.value, value: next };
    return;
  }
  const before = source[kind].map((o) => o.id);
  if (selected.length <= 100 && (before.length !== selected.length || before.some((id) => !selected.includes(id))))
    return { kind, before, value: selected };
}

export function choices(d: Draft, destinations: Option[]): Option[] {
  const source = d.source;
  if (d.kind === "create") return destinations;
  if (d.field) return d.field.options;
  if (!source) return [];
  const options =
    d.kind === "labels"
      ? [...source.labels, ...source.availableLabels]
      : d.kind === "assignees"
        ? [...source.assignees, ...source.assignableUsers].map((u) => ({ id: u.id, name: `@${u.login}` }))
        : [];
  return [...new Map(options.map((o) => [o.id, o])).values()];
}
