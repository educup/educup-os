import type { Actor, Issue, IssueColumn, IssuesView, ProjectField } from "@agenteschat/client";
import { byUrgency, fieldKey, fieldOfKey, priorityScale } from "@agenteschat/client/lib/issue-fields";
import { ISSUES_SLICES, PRIORITY_ORDER, sliceCounts } from "@agenteschat/client/lib/issues-view";
import { nameOrder } from "@agenteschat/client/lib/order";
import { bySprintStart } from "@agenteschat/client/lib/sprints";
import { Button, ColorDot, Icon, ListRow, Menu, MenuCheckboxItem, MenuSeparator, ScrollArea } from "@agenteschat/ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "@/components/AgentAvatar";
import { actorFromKey, useActors } from "@/components/actors";
import { useColumnTitle } from "@/lib/issues";
import { useOpenParam } from "@/lib/open-param";
import type { useSprints } from "./IssueSprints";
import { PRIORITY_ICON } from "./IssuesToolbar";
import { StageIcon } from "./TaskColors";

type Slice = IssuesView["slice"];

/** The value picked in the panel, in the URL beside its field (`?slice=assignee.person:…`): a reload or Back keeps it. */
export function useSliceValue(slice: Slice): [string | null, (value: string | null) => void] {
  const [param, set] = useOpenParam("slice");
  const prefix = `${slice}.`;
  // One picked under another field (an old link, the field changed on another device) says nothing of this one.
  const value = slice !== "none" && param?.startsWith(prefix) ? param.slice(prefix.length) : null;
  return [value, (next) => set(next === null ? null : prefix + next)];
}

/** The scale a board's priorities are split by: its project's own, if it has one. */
export const sliceScale = (sprints: ReturnType<typeof useSprints>, projectId: string | undefined) =>
  priorityScale(sprints.of(projectId)?.fields);

/**
 * The panel beside the tasks, as GitHub's "Slice by": each value of one field with how many of the tasks on screen have
 * it. A press shows only those, another shows them all again. The counts follow the filters, never the value picked.
 */
export function SlicePanel({
  slice,
  value,
  issues,
  every,
  columns,
  sprints,
  projectId,
  fields,
  onSlice,
  onPick,
}: {
  slice: Exclude<Slice, "none">;
  value: string | null;
  /** The tasks the filters leave. */
  issues: Issue[];
  /** Every task loaded: whose values can show empty. */
  every: Issue[];
  columns: IssueColumn[];
  sprints: ReturnType<typeof useSprints>;
  /** The project whose board it is. */
  projectId: string | undefined;
  /** The fields its GitHub project brings, to split by too. */
  fields: ProjectField[];
  onSlice: (slice: Slice) => void;
  onPick: (value: string | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const actors = useActors();
  const title = useColumnTitle();
  const [empty, setEmpty] = useState(false);
  const scale = slice === "priority" ? sliceScale(sprints, projectId) : undefined;
  const field = fields.find((f) => f.id === fieldOfKey(slice));
  const counts = sliceCounts(issues, slice, scale);
  const all = sliceCounts(every, slice, scale);
  const byName = (a: { name: string }, b: { name: string }) => nameOrder(i18n.language)(a.name, b.name);
  type Value = { key: string; name: string; lead?: ReactNode };
  const none = (name: string): Value => ({ key: "none", name });
  const valuesOf = (): Value[] => {
    switch (slice) {
      case "assignee":
        return [
          ...[...all.keys()]
            .map((k) => actorFromKey(k))
            .filter((a): a is Actor => a !== null)
            .map((actor) => ({
              key: `${actor.type}:${actor.id}`,
              name: actors.name(actor),
              lead: <ActorAvatar actor={actor} name={actors.name(actor)} size="xs" />,
            }))
            .sort(byName),
          { ...none(t("issues.noAssignee")), lead: <Icon name="person" size={16} /> },
        ];
      case "stage":
        return columns.map((c) => ({
          key: c.id,
          name: title(c),
          lead: <StageIcon stage={c.stage} color={sprints.colors.column(c, projectId)} />,
        }));
      case "priority":
        if (scale)
          return [
            ...byUrgency(scale).map((o) => ({ key: o.id, name: o.name, lead: <ColorDot color={o.color} /> })),
            { ...none(t("issues.fields.none", { field: t("issues.form.priority") })), lead: <ColorDot /> },
          ];
        return PRIORITY_ORDER.map((p) => ({
          key: p,
          name: t(`issues.priority.${p}`),
          lead: <Icon name={PRIORITY_ICON[p]} size={16} />,
        }));
      case "sprint":
        return [
          ...[...sprints.byId.values()]
            .filter((s) => all.has(s.id) || sprints.marks.has(s.id))
            .sort(bySprintStart)
            .map((s) => ({ key: s.id, name: s.name, lead: <Icon name="repeat" size={16} /> })),
          none(t("issues.sprints.none")),
        ];
      case "project": {
        const projects = new Map(every.flatMap((i) => (i.project ? [[i.project.id, i.project]] : [])));
        return [
          ...[...projects.values()]
            .map((p) => ({ key: p.id, name: p.name, lead: <ColorDot color={p.color} /> }))
            .sort(byName),
          none(t("issues.projects.none")),
        ];
      }
      case "label":
        return [
          ...[...all.keys()]
            .filter((k) => k !== "none")
            .map((key) => {
              const name = key.slice("label:".length);
              const color = every.find((i) => i.labels.includes(name))?.project?.id;
              return { key, name, lead: <ColorDot color={sprints.colors.label(name, color)} /> };
            })
            .sort(byName),
          none(t("issues.slice.noLabel")),
        ];
      default:
        return [
          ...(field?.options ?? []).map((o) => ({ key: o.id, name: o.name, lead: <ColorDot color={o.color} /> })),
          { ...none(t("issues.fields.none", { field: field?.name ?? "" })), lead: <ColorDot /> },
        ];
    }
  };
  const values = valuesOf();
  const shown = values.filter((v) => empty || counts.has(v.key) || v.key === value);
  const hidden = values.some((v) => !counts.has(v.key) && v.key !== value);
  const nameOf = (s: Slice) =>
    fields.find((f) => f.id === fieldOfKey(s))?.name ?? t(`issues.display.slices.${s as "none"}`);
  const name = nameOf(slice);
  return (
    <section className="issue-slice" aria-label={t("issues.slice.label", { field: name })}>
      <Menu
        align="start"
        label={t("issues.display.slice")}
        trigger={
          <Button size="sm" variant="ghost" className="issue-slice__field" title={t("issues.display.slice")}>
            {name}
            <Icon name="chevronDown" size={14} />
          </Button>
        }
      >
        {[...ISSUES_SLICES.filter((s) => s !== "none"), ...fields.map((f) => fieldKey(f.id))].map((s) => (
          <MenuCheckboxItem key={s} closes checked={s === slice} onCheckedChange={() => onSlice(s)}>
            {nameOf(s)}
          </MenuCheckboxItem>
        ))}
        <MenuSeparator />
        <MenuCheckboxItem closes checked={false} onCheckedChange={() => onSlice("none")}>
          {t("issues.slice.stop")}
        </MenuCheckboxItem>
      </Menu>
      <ScrollArea className="issue-slice__values">
        {shown.map((v) => (
          <ListRow
            key={v.key}
            className="issue-slice__value"
            aria-pressed={v.key === value}
            lead={v.lead}
            title={v.name}
            trailing={<span className="tabular">{counts.get(v.key) ?? 0}</span>}
            onClick={() => onPick(v.key === value ? null : v.key)}
          />
        ))}
        {(empty || hidden) && (
          <Button size="sm" variant="ghost" className="issue-slice__more" onClick={() => setEmpty(!empty)}>
            {t(empty ? "issues.slice.hideEmpty" : "issues.slice.showEmpty")}
          </Button>
        )}
      </ScrollArea>
    </section>
  );
}
