import type { Actor, Issue, IssuePriority, IssuesView, ProjectField } from "@agenteschat/client";
import { fieldKey, fieldOfKey } from "@agenteschat/client/lib/issue-fields";
import {
  DONE_RECENT_DAYS,
  ISSUE_CARD_FIELDS,
  ISSUES_DONE,
  ISSUES_GROUPS,
  ISSUES_SLICES,
  type IssuesViewChange,
  isDefaultIssuesView,
  issueAssigneeKeys,
  PRIORITY_ORDER,
  SPRINT_FILTERS,
} from "@agenteschat/client/lib/issues-view";
import { nameOrder } from "@agenteschat/client/lib/order";
import {
  Button,
  cx,
  FilterMenu,
  Icon,
  type IconName,
  MenuCheckboxItem,
  MenuHeading,
  MenuSeparator,
  Segmented,
  Select,
  Switch,
} from "@agenteschat/ui";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "@/components/AgentAvatar";
import { actorFromKey, actorKey, NO_ACTOR, useActors } from "@/components/actors";
import { useFilterCopy } from "@/components/filters";
import { useOrg } from "@/components/org-context";
import { LayoutCards, ViewOptions } from "@/components/ViewOptions";
import { SortBy } from "./IssueSort";

/** Each priority's mark: the chips', and a flag for the normal one (which has no chip). */
export const PRIORITY_ICON: Record<IssuePriority, IconName> = { high: "arrowUp", normal: "flag", low: "dash" };

const toggled = <V extends string>(list: V[], value: V) =>
  list.includes(value) ? list.filter((v) => v !== value) : [...list, value];

/**
 * "Filtro" and the filters in use. One menu filters by assignee (whoever reads the view, each agent and person with a task here, nobody),
 * by priority, by sprint and by label (the ones the tasks here have); each filter in use shows as a chip that opens the same menu, with a × to take it off.
 */
export function IssueFilters({
  view,
  issues,
  sprints,
  onChange,
  onlyMine,
}: {
  view: IssuesView;
  /** A link opened the page on my tasks alone: a filter of the page and not of the view, with its way off. */
  onlyMine?: { clear: () => void } | undefined;
  /** The tasks loaded: who has one is who the menu offers. */
  issues: Issue[];
  /** Some project has sprints: they can be filtered by. */
  sprints: boolean;
  onChange: (change: IssuesViewChange) => void;
}) {
  const { t, i18n } = useTranslation();
  const { me } = useOrg();
  const actors = useActors();
  const copy = useFilterCopy();
  // By name too, myself among them: on a view everyone sees, "my tasks" and "Ana's tasks" are two filters.
  const keys = new Set([...issues.flatMap(issueAssigneeKeys), ...view.assignees]);
  keys.delete(NO_ACTOR);
  // Agents first, then people, each by name.
  const kind = (a: Actor) => (a.type === "agent" ? 0 : 1);
  const others = [...keys]
    .map((k) => actorFromKey(k))
    .filter((a): a is Actor => a !== null)
    .sort((a, b) => kind(a) - kind(b) || nameOrder(i18n.language)(actors.name(a), actors.name(b)));
  const nameOf = (key: string) => {
    const actor = actorFromKey(key);
    return actor ? actors.name(actor) : t("issues.noAssignee");
  };
  const labels = [...new Set([...issues.flatMap((i) => i.labels), ...view.labels])].sort((a, b) =>
    nameOrder(i18n.language)(a, b),
  );
  const who: { key: string; label: string; actor: Actor | null }[] = [
    ...others.map((a) => ({ key: actorKey(a), label: actors.name(a), actor: a })),
    { key: NO_ACTOR, label: t("issues.noAssignee"), actor: null },
  ];
  const items = (
    <>
      <MenuHeading>{t("issues.assigneeFilter")}</MenuHeading>
      <MenuCheckboxItem
        checked={view.assignedToMe}
        onCheckedChange={() => onChange({ assignedToMe: !view.assignedToMe })}
        leading={<ActorAvatar actor={{ type: "person", id: me.user.id }} name={me.user.name} size="xs" />}
      >
        {t("issues.assignedToMe")}
      </MenuCheckboxItem>
      {who.map((o) => (
        <MenuCheckboxItem
          key={o.key}
          checked={view.assignees.includes(o.key)}
          onCheckedChange={() => onChange({ assignees: toggled(view.assignees, o.key) })}
          leading={
            o.actor ? <ActorAvatar actor={o.actor} name={o.label} size="xs" /> : <Icon name="person" size={16} />
          }
        >
          {o.label}
        </MenuCheckboxItem>
      ))}
      <MenuSeparator />
      <MenuHeading>{t("issues.priorityFilter")}</MenuHeading>
      {PRIORITY_ORDER.map((p) => (
        <MenuCheckboxItem
          key={p}
          icon={PRIORITY_ICON[p]}
          checked={view.priorities.includes(p)}
          onCheckedChange={() => onChange({ priorities: toggled(view.priorities, p) })}
        >
          {t(`issues.priority.${p}`)}
        </MenuCheckboxItem>
      ))}
      {(sprints || view.sprints.length > 0) && (
        <>
          <MenuSeparator />
          <MenuHeading>{t("issues.sprints.label")}</MenuHeading>
          {SPRINT_FILTERS.map((s) => (
            <MenuCheckboxItem
              key={s}
              icon={s === "none" ? "dash" : "repeat"}
              checked={view.sprints.includes(s)}
              onCheckedChange={() => onChange({ sprints: toggled(view.sprints, s) })}
            >
              {t(`issues.sprints.${s}`)}
            </MenuCheckboxItem>
          ))}
        </>
      )}
      {labels.length > 0 && (
        <>
          <MenuSeparator />
          <MenuHeading>{t("issues.labelFilter")}</MenuHeading>
          {labels.map((l) => (
            <MenuCheckboxItem
              key={l}
              checked={view.labels.includes(l)}
              onCheckedChange={() => onChange({ labels: toggled(view.labels, l) })}
            >
              {l}
            </MenuCheckboxItem>
          ))}
        </>
      )}
    </>
  );
  const chips: { key: string; icon: IconName; filter?: string; value: string; clear: () => void }[] = [
    ...(onlyMine || view.assignedToMe
      ? [
          {
            key: "me",
            icon: "person" as const,
            value: t("issues.assignedToMe"),
            // Off in one press, where a link and the view both ask for it.
            clear: () => {
              onlyMine?.clear();
              if (view.assignedToMe) onChange({ assignedToMe: false });
            },
          },
        ]
      : []),
    ...view.assignees.map((k) => ({
      key: k,
      icon: "person" as const,
      filter: t("issues.assigneeFilter"),
      value: nameOf(k),
      clear: () => onChange({ assignees: view.assignees.filter((x) => x !== k) }),
    })),
    ...view.priorities.map((p) => ({
      key: p,
      icon: "alert" as const,
      filter: t("issues.priorityFilter"),
      value: t(`issues.priority.${p}`),
      clear: () => onChange({ priorities: view.priorities.filter((x) => x !== p) }),
    })),
    ...SPRINT_FILTERS.filter((s) => view.sprints.includes(s)).map((s) => ({
      key: `sprint:${s}`,
      icon: "repeat" as const,
      filter: t("issues.sprints.label"),
      value: t(`issues.sprints.${s}`),
      clear: () => onChange({ sprints: view.sprints.filter((x) => x !== s) }),
    })),
    ...view.labels.map((l) => ({
      key: `label:${l}`,
      icon: "pin" as const,
      filter: t("issues.labelFilter"),
      value: l,
      clear: () => onChange({ labels: view.labels.filter((x) => x !== l) }),
    })),
  ];
  return (
    <FilterMenu
      label={t("issues.filters")}
      buttonText={t("issues.filterButton")}
      chips={chips.map((c) => ({
        key: c.key,
        icon: c.icon,
        text: c.filter ? t("issues.filterValue", { filter: c.filter, value: c.value }) : c.value,
        clearLabel: copy.clearOf(c.value),
        clear: c.clear,
      }))}
    >
      {items}
    </FilterMenu>
  );
}

/**
 * "Exibição": the button reads the layout and the grouping ("Quadro · Etapa") and opens the choices: board or list,
 * group by stage, assignee, priority or sprint, the panel that splits them ("Slice by"), the order inside each group, what the cards show, which finished tasks show,
 * canceled tasks, groups with no task. Every
 * change is kept for the person in this workspace at once, as a person expects, so nothing says it; "Voltar ao padrão"
 * when it differs from the default.
 */
export function DisplayButton({
  view,
  sprints,
  fields,
  onChange,
}: {
  view: IssuesView;
  /** The fields the GitHub projects on this board bring, to group and split by too. */
  fields: ProjectField[];
  /** Some project has sprints: the tasks can be grouped and split by them. */
  sprints: boolean;
  /** `null`: back to the default. */
  onChange: (change: IssuesViewChange | null) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const layoutName = t(view.layout === "board" ? "issues.board" : "issues.list");
  const fieldName = (key: string) => fields.find((f) => f.id === fieldOfKey(key))?.name;
  const groups = [
    ...ISSUES_GROUPS.filter((g) => g !== "sprint" || sprints || view.group === g).map((g) => ({
      value: g,
      label: t(`issues.display.by.${g as "stage"}`),
    })),
    ...fields.map((f) => ({ value: fieldKey(f.id), label: f.name })),
  ];
  const groupName = groups.find((g) => g.value === view.group)?.label ?? t("issues.display.by.stage");
  return (
    <ViewOptions
      label={t("issues.display.title")}
      buttonLabel={t("issues.display.label", { layout: layoutName, group: groupName })}
      icon={view.layout === "board" ? "grid" : "list"}
      layout={layoutName}
      detail={groupName}
    >
      <LayoutCards
        label={t("issues.display.layout")}
        value={view.layout}
        onChange={(layout) => onChange({ layout })}
        options={(["board", "list"] as const).map((l) => ({
          value: l,
          label: t(l === "board" ? "issues.board" : "issues.list"),
          picture: l,
        }))}
      />
      {/* A few choices side by side; with a project's own fields they are too many for one line. */}
      <div className={cx("view-options__row", fields.length === 0 && "view-options__row--col")}>
        <span className="view-options__label">{t("issues.display.group")}</span>
        {fields.length === 0 ? (
          <Segmented
            size="sm"
            label={t("issues.display.group")}
            value={view.group}
            onValueChange={(group) => onChange({ group })}
            options={groups}
          />
        ) : (
          <Select
            size="sm"
            aria-label={t("issues.display.group")}
            value={view.group}
            onValueChange={(group) => onChange({ group })}
            options={groups}
          />
        )}
      </div>
      <div className="view-options__row">
        <span className="view-options__label">{t("issues.display.slice")}</span>
        <Select
          size="sm"
          aria-label={t("issues.display.slice")}
          value={view.slice}
          onValueChange={(slice) => onChange({ slice })}
          options={[
            ...ISSUES_SLICES.filter((s) => s !== "sprint" || sprints || view.slice === s),
            ...fields.map((f) => fieldKey(f.id)),
          ].map((s) => ({ value: s, label: fieldName(s) ?? t(`issues.display.slices.${s as "none"}`) }))}
        />
      </div>
      <SortBy view={view} sprints={sprints} fields={fields} onChange={onChange} />
      <div className="view-options__row view-options__row--col">
        <span className="view-options__label" id={`${id}-fields`}>
          {t("issues.display.fields")}
        </span>
        {/* biome-ignore lint/a11y/useSemanticElements: toggles that read their group's name, not a fieldset */}
        <div className="view-options__fields" role="group" aria-labelledby={`${id}-fields`}>
          {ISSUE_CARD_FIELDS.filter((f) => (f !== "sprint" || sprints) && (f !== "fields" || fields.length > 0)).map(
            (f) => (
              <Button
                key={f}
                size="sm"
                variant="ghost"
                icon={view.fields[f] ? "check" : undefined}
                aria-pressed={view.fields[f]}
                onClick={() => onChange({ fields: { ...view.fields, [f]: !view.fields[f] } })}
              >
                {t(`issues.display.field.${f}`)}
              </Button>
            ),
          )}
        </div>
      </div>
      <div className="view-options__row view-options__row--col">
        <span className="view-options__label">{t("issues.display.done")}</span>
        <Segmented
          size="sm"
          label={t("issues.display.done")}
          value={view.done}
          onValueChange={(done) => onChange({ done })}
          options={ISSUES_DONE.map((d) => ({
            value: d,
            label: t(`issues.display.doneIs.${d}`, { days: DONE_RECENT_DAYS }),
          }))}
        />
      </div>
      <div className="view-options__row">
        <label className="view-options__label" htmlFor={`${id}-canceled`}>
          {t("issues.showCanceled")}
        </label>
        <Switch
          id={`${id}-canceled`}
          checked={view.showCanceled}
          onCheckedChange={(showCanceled) => onChange({ showCanceled })}
        />
      </div>
      <div className="view-options__row">
        <label className="view-options__label" htmlFor={`${id}-empty`}>
          {t("issues.display.hideEmpty")}
        </label>
        <Switch id={`${id}-empty`} checked={view.hideEmpty} onCheckedChange={(hideEmpty) => onChange({ hideEmpty })} />
      </div>
      {!isDefaultIssuesView(view) && (
        <div className="view-options__foot">
          <button type="button" className="ac-link view-options__reset" onClick={() => onChange(null)}>
            {t("issues.display.reset")}
          </button>
        </div>
      )}
    </ViewOptions>
  );
}
