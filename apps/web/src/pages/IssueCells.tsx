import {
  type Issue,
  type IssueCardField,
  type IssuePatch,
  type IssuePriority,
  type IssuesView,
  type ProjectField,
  useIssueAction,
} from "@agenteschat/client";
import { byUrgency, priorityScale, selectFields } from "@agenteschat/client/lib/issue-fields";
import { NO_PROJECT } from "@agenteschat/client/lib/issue-projects";
import {
  Button,
  ColorDot,
  DatePicker,
  Icon,
  MenuAt,
  MenuCheckboxItem,
  MenuHeading,
  MenuSeparator,
  Popover,
} from "@agenteschat/ui";
import {
  createContext,
  Fragment,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { PRIORITIES } from "@/lib/issues";
import { AssigneesPicker } from "./IssueAssignees";
import { LabelsPicker } from "./IssueFields";
import { useIssueFields } from "./IssuePage";
import { useProjectOptions } from "./IssueProjects";
import { useSprintOptions, useSprints } from "./IssueSprints";
import { PRIORITY_ICON } from "./IssuesToolbar";
import type { CardHandlers } from "./issue-drag";

/** The table's columns that change right there, in the row's order. The others say what other places decide. */
const CELLS = [
  "stage",
  "assignee",
  "project",
  "label",
  "priority",
  "fields",
  "sprint",
  "due",
] as const satisfies readonly IssueCardField[];
type Cell = (typeof CELLS)[number];

/** Whether a task has this field to change, and what opens its choices beside the cell pressed. */
interface CellsApi {
  has: (issue: Issue, cell: Cell) => boolean;
  open: (issue: Issue, cell: Cell, at: HTMLElement) => void;
}
const Cells = createContext<CellsApi | null>(null);

/** Whether a task that shows it as a table has cells to change: `edits` is who may change tasks. */
export function IssueCells({ issues, edits, children }: { issues: Issue[]; edits: boolean; children: ReactNode }) {
  const { org } = useOrg();
  const { projects } = useSprints(org.id);
  const [editing, setEditing] = useState<{ id: string; number: number; cell: Cell; at: HTMLElement } | null>(null);
  const api = useMemo<CellsApi | null>(() => {
    if (!edits) return null;
    // Only a project shared from GitHub has fields of its own, and only some have sprints.
    const own = new Map(projects.map((p) => [p.projectId, p]));
    const has = (i: Issue, cell: Cell) => {
      const project = own.get(i.project?.id ?? "");
      if (cell === "sprint") return Boolean(i.sprint || project?.sprints.length);
      if (cell === "fields") return selectFields(project?.fields).length > 0;
      return true;
    };
    return { has, open: (i, cell, at) => setEditing({ id: i.id, number: i.number, cell, at }) };
  }, [edits, projects]);
  const issue = editing && issues.find((i) => i.id === editing.id);
  const close = useCallback(() => {
    setEditing(null);
    if (!editing) return;
    // The row may stand in another group by now: the focus goes to the cell where it is, as the task's own.
    requestAnimationFrame(() => {
      const lost = !document.activeElement || document.activeElement === document.body;
      if (!lost) return;
      const row = document.querySelector(`[data-card="${editing.number}"]`)?.closest("[data-slot]");
      row?.querySelector<HTMLElement>(`[data-cell="${editing.cell}"]`)?.focus({ preventScroll: true });
    });
  }, [editing]);
  return (
    <Cells.Provider value={api}>
      {children}
      {editing && issue && (
        <CellEditor
          key={`${editing.id} ${editing.cell}`}
          issue={issue}
          cell={editing.cell}
          at={editing.at}
          onClose={close}
        />
      )}
    </Cells.Provider>
  );
}

/**
 * A row's cells to change, each over what the row says in that column, beside the row's link and not in it (a button in
 * a link can't be pressed by name). They are off the Tab order, or a table of a hundred tasks would hold hundreds of
 * stops: the arrows go from the row into them (`moveInRow`).
 */
export function RowCells({
  issue: i,
  fields,
  drag,
  onContextMenu,
}: {
  issue: Issue;
  fields: IssuesView["fields"];
  drag: CardHandlers;
  onContextMenu: (e: MouseEvent) => void;
}) {
  const { t } = useTranslation();
  const cells = useContext(Cells);
  if (!cells) return null;
  return CELLS.filter((c) => fields[c] && cells.has(i, c)).map((c) => (
    <Button
      key={c}
      variant="bare"
      tabIndex={-1}
      className="issue-cell"
      data-cell={c}
      aria-haspopup={c === "assignee" || c === "label" || c === "due" ? "dialog" : "menu"}
      aria-label={t("issues.table.change", { column: t(`issues.display.field.${c}`), number: i.number })}
      onClick={(e) => cells.open(i, c, e.currentTarget)}
      onPointerDown={drag.onPointerDown}
      onContextMenu={onContextMenu}
      onKeyDown={moveInRow}
    />
  ));
}

/**
 * The arrows across a row: Right goes from its link into its cells, Left back out to it, Up and Down to the same cell of
 * the task over or under it, Esc to the link.
 */
export function moveInRow(e: KeyboardEvent<HTMLElement>) {
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.defaultPrevented) return;
  const row = e.currentTarget.closest("[data-slot]");
  if (!row) return;
  const cell = e.currentTarget.dataset.cell;
  const stops = [...row.querySelectorAll<HTMLElement>("[data-card], [data-cell]")];
  const at = stops.indexOf(e.currentTarget);
  const across = (by: 1 | -1) => {
    const rows = [...(row.closest(".issue-table")?.querySelectorAll("[data-slot]:not([hidden])") ?? [])];
    return rows[rows.indexOf(row) + by]?.querySelector<HTMLElement>(`[data-cell="${cell}"]`);
  };
  const to =
    e.key === "ArrowRight"
      ? stops[at + 1]
      : e.key === "ArrowLeft"
        ? stops[at - 1]
        : !cell
          ? undefined
          : e.key === "Escape"
            ? stops[0]
            : e.key === "ArrowDown"
              ? across(1)
              : e.key === "ArrowUp"
                ? across(-1)
                : undefined;
  if (!to) return;
  e.preventDefault();
  to.focus();
}

/** Where a cell stands, also once its row left for another group while its choices are open. */
export function useBesideCell(cell: HTMLElement) {
  const [place] = useState(() => {
    let last = cell.getBoundingClientRect();
    const getBoundingClientRect = () => {
      if (cell.isConnected) last = cell.getBoundingClientRect();
      return last;
    };
    return { current: { getBoundingClientRect } as HTMLElement };
  });
  return place;
}

/** One cell's choices, the same as the task's own field's, saved as they are picked. */
function CellEditor({
  issue: i,
  cell,
  at,
  onClose,
}: {
  issue: Issue;
  cell: Cell;
  at: HTMLElement;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const f = useIssueFields(i);
  const action = useIssueAction(org.id);
  const place = useBesideCell(at);
  const update = (patch: IssuePatch) => action.mutate({ type: "update", id: i.id, patch });
  const label = t(`issues.display.field.${cell}`);
  if (cell === "due") return <DatePicker {...f.due} placeBy={place} onClose={onClose} />;
  if (cell === "assignee" || cell === "label")
    return (
      <Popover
        open
        onOpenChange={(open) => !open && onClose()}
        label={label}
        side="bottom"
        className="issue-cellpop"
        placeBy={place}
        trigger={<span hidden />}
      >
        {cell === "assignee" ? (
          <AssigneesPicker value={f.who.value} onChange={f.who.onChange} />
        ) : (
          <LabelsPicker value={i.labels} projectId={i.project?.id} onChange={(labels) => update({ labels })} />
        )}
      </Popover>
    );
  const { left: x, top: y, width, height } = place.current.getBoundingClientRect();
  // On the page's body: the tasks' area is a containing block of its own, where a fixed point lands elsewhere.
  return createPortal(
    <MenuAt at={{ x, y, width, height }} label={label} onClose={onClose}>
      {cell === "stage" ? (
        <StageChoices field={f.column} />
      ) : cell === "project" ? (
        <ProjectChoices issue={i} onChange={update} />
      ) : cell === "sprint" ? (
        <SprintChoices issue={i} onChange={update} />
      ) : (
        <FieldChoices issue={i} priority={cell === "priority"} onChange={update} />
      )}
    </MenuAt>,
    document.body,
  );
}

/** A choice of one: picking it saves it and closes the menu. */
export function Choice({
  on,
  leading,
  description,
  pick,
  children,
}: {
  on: boolean;
  leading?: ReactNode;
  description?: string;
  pick: () => void;
  children: ReactNode;
}) {
  return (
    <MenuCheckboxItem
      closes
      checked={on}
      leading={leading}
      description={description}
      onCheckedChange={() => !on && pick()}
    >
      {children}
    </MenuCheckboxItem>
  );
}

export function StageChoices({
  field,
}: {
  field: Pick<ReturnType<typeof useIssueFields>["column"], "options" | "onChange"> & { value: string | undefined };
}) {
  return field.options.map((o, n) => (
    <Fragment key={o.value}>
      {"group" in o && o.group !== (field.options[n - 1] as typeof o | undefined)?.group && (
        <MenuHeading>{o.group}</MenuHeading>
      )}
      <Choice on={o.value === field.value} leading={o.leading} pick={() => field.onChange(o.value)}>
        {o.label}
      </Choice>
    </Fragment>
  ));
}

type Change = (patch: IssuePatch) => void;

function ProjectChoices({ issue: i, onChange }: { issue: Issue; onChange: Change }) {
  return useProjectOptions(i.project, false).map((o) => {
    const id = o.value === NO_PROJECT ? null : o.value;
    return (
      <Choice
        key={o.value}
        on={id === (i.project?.id ?? null)}
        leading={"leading" in o ? o.leading : undefined}
        pick={() => onChange({ projectId: id })}
      >
        {o.label}
      </Choice>
    );
  });
}

function SprintChoices({ issue: i, onChange }: { issue: Issue; onChange: Change }) {
  return useSprintOptions(i).map((o) => (
    <Choice
      key={o.id ?? ""}
      on={o.id === (i.sprint?.id ?? null)}
      description={o.description}
      pick={() => onChange({ sprintId: o.id })}
    >
      {o.label}
    </Choice>
  ));
}

/** The priority, on the project's own scale or the workspace's three, or the project's other fields one after another. */
function FieldChoices({ issue: i, priority, onChange }: { issue: Issue; priority: boolean; onChange: Change }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const fields = useSprints(org.id).of(i.project?.id)?.fields;
  const scale = priorityScale(fields);
  const choices = (field: ProjectField, name: string, options: ProjectField["options"]) => {
    const value = i.fields?.find((f) => f.id === field.id)?.value.id ?? null;
    return [...options, null].map((o) => (
      <Choice
        key={o?.id ?? ""}
        on={(o?.id ?? null) === value}
        leading={<ColorDot color={o?.color} />}
        pick={() => onChange({ fields: { [field.id]: o?.id ?? null } })}
      >
        {o?.name ?? t("issues.fields.none", { field: name })}
      </Choice>
    ));
  };
  if (priority && scale) return choices(scale, t("issues.form.priority"), byUrgency(scale));
  if (priority)
    return PRIORITIES.map((p: IssuePriority) => (
      <Choice
        key={p}
        on={p === i.priority}
        leading={<Icon name={PRIORITY_ICON[p]} size={16} />}
        pick={() => onChange({ priority: p })}
      >
        {t(`issues.priority.${p}`)}
      </Choice>
    ));
  const others = selectFields(fields);
  return others.map((field, n) => (
    <Fragment key={field.id}>
      {n > 0 && <MenuSeparator />}
      {others.length > 1 && <MenuHeading>{field.name}</MenuHeading>}
      {choices(field, field.name, field.options)}
    </Fragment>
  ));
}
