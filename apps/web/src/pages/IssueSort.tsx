import type { IssueCardField, IssueSort, IssueSortField, IssuesView, ProjectField } from "@agenteschat/client";
import { freeSorts, naturalSort, pressSort, sortDirection, sortName } from "@agenteschat/client/lib/issue-sorts";
import type { IssuesViewChange } from "@agenteschat/client/lib/issues-view";
import { Button, CloseButton, Icon, Select } from "@agenteschat/ui";
import { Fragment, useId } from "react";
import { useTranslation } from "react-i18next";
import "./issue-sort.css";

/** What the list's columns order by when their name is pressed. */
export const COLUMN_SORT: Partial<Record<IssueCardField, IssueSortField>> = {
  stage: "stage",
  assignee: "assignee",
  project: "project",
  label: "label",
  priority: "priority",
  sprint: "sprint",
  due: "due",
};

/**
 * "Sort by" in "Display": the first field with its direction, then "Then by" for each one that breaks the ties of the
 * ones before. A field is in the order once; "Manual" is no rule at all.
 */
export function SortBy({
  view,
  sprints,
  fields,
  onChange,
}: {
  view: IssuesView;
  sprints: boolean;
  /** The projects' own fields on this board. */
  fields: ProjectField[];
  onChange: (change: IssuesViewChange) => void;
}) {
  const { t } = useTranslation();
  const { sorts } = view;
  const save = (next: IssueSort[]) => onChange({ sorts: next });
  const nameOf = (by: IssueSortField) => sortName(t, by, fields);
  const free = freeSorts(sorts, sprints, fields);
  const [next] = free;
  const option = (by: IssueSortField) => ({ value: by as IssueSortField | "manual", label: nameOf(by) });
  const manual = { value: "manual" as const, label: t("issues.display.order.manual") };
  const row = (rule: IssueSort | undefined, k: number) => {
    const label = t(k === 0 ? "issues.display.sort" : "issues.display.order.next");
    return (
      // By its place, so choosing another field keeps the focus on its select.
      <Fragment key={k}>
        <span className="view-options__label">{label}</span>
        <Select
          size="sm"
          aria-label={label}
          value={rule?.by ?? "manual"}
          onValueChange={(by) =>
            save(by === "manual" ? [] : rule ? sorts.map((s) => (s === rule ? naturalSort(by) : s)) : [naturalSort(by)])
          }
          options={[...(k === 0 ? [manual] : []), ...(rule ? [option(rule.by)] : []), ...free.map(option)]}
        />
        {rule && (
          <>
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon={rule.desc ? "arrowDown" : "arrowUp"}
              aria-label={`${nameOf(rule.by)}: ${sortDirection(t, rule)}`}
              title={sortDirection(t, rule)}
              onClick={() => save(sorts.map((s) => (s === rule ? { ...s, desc: !s.desc } : s)))}
            />
            <CloseButton
              label={t("channel.removeFile", { name: nameOf(rule.by) })}
              onClick={() => save(sorts.filter((s) => s !== rule))}
            />
          </>
        )}
      </Fragment>
    );
  };
  return (
    <div className="issue-sorts">
      {sorts.length === 0 ? row(undefined, 0) : sorts.map(row)}
      {sorts.length > 0 && next && (
        <Button size="sm" variant="ghost" icon="plus" onClick={() => save([...sorts, naturalSort(next)])}>
          {t("issues.display.order.next")}
        </Button>
      )}
    </div>
  );
}

/**
 * A column's name that orders the list: a press orders by it alone, another the other way round, a third gives the
 * board's own order back. With Shift it joins the order as its next rule. The arrow is its direction and, among
 * several, the number is its place.
 */
export function SortHead({
  by,
  name,
  sorts,
  onSort,
}: {
  by: IssueSortField;
  name: string;
  sorts: IssueSort[];
  onSort: (sorts: IssueSort[]) => void;
}) {
  const { t } = useTranslation();
  const saysId = useId();
  const at = sorts.findIndex((s) => s.by === by);
  const rule = sorts[at];
  const place = rule && sorts.length > 1 ? at + 1 : null;
  return (
    <button
      type="button"
      className="issue-table__sort"
      aria-pressed={Boolean(rule)}
      aria-describedby={rule && saysId}
      title={t("issues.table.sortBy", { column: name })}
      onClick={(e) => onSort(pressSort(sorts, by, e.shiftKey))}
    >
      <span className="issue-table__name">{name}</span>
      <Icon name={rule && !rule.desc ? "arrowUp" : "arrowDown"} size={14} />
      {place && (
        <span className="issue-table__place tabular" aria-hidden="true">
          {place}
        </span>
      )}
      {/* The table has no column headers to hold `aria-sort`: the button says its direction and place itself. */}
      {rule && (
        <span id={saysId} hidden>
          {[sortDirection(t, rule), place].filter(Boolean).join(", ")}
        </span>
      )}
    </button>
  );
}
