import { type Issue, type IssuePriority, useIssueColumns, useIssues, useIssuesBulk } from "@agenteschat/client";
import {
  assigneeCounts,
  type BulkChange,
  bulkPriorities,
  bulkSprints,
  commonOf,
  labelCounts,
} from "@agenteschat/client/lib/bulk-issues";
import { rangeOf } from "@agenteschat/client/lib/drive";
import { errorText } from "@agenteschat/client/lib/errors";
import { type BulkWrite, bulkSteps, markOf, nextMark } from "@agenteschat/client/lib/issue-bulk";
import {
  byUrgency,
  fieldKey,
  fieldValueOf,
  labelChoices,
  labelOf,
  ownPriority,
  selectFields,
} from "@agenteschat/client/lib/issue-fields";
import { NO_PROJECT } from "@agenteschat/client/lib/issue-projects";
import { canDeleteIssue } from "@agenteschat/client/lib/issues";
import { can } from "@agenteschat/client/lib/permissions";
import {
  BulkBar,
  Button,
  Checkbox,
  ColorDot,
  DatePicker,
  Dialog,
  DialogFooter,
  Icon,
  type IconName,
  Menu,
  MenuAt,
  MenuHeading,
  MenuItem,
  MenuNote,
  MenuSeparator,
  OPEN_LAYER,
  Popover,
  ScrollArea,
  SearchField,
  typingInField,
  useMatchMedia,
  useSelection,
} from "@agenteschat/ui";
import { useRouterState } from "@tanstack/react-router";
import {
  createContext,
  Fragment,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "@/components/AgentAvatar";
import { actorFromKey, actorKey } from "@/components/actors";
import { type PickKey, useMemberRows } from "@/components/MemberPicker";
import { useOrg } from "@/components/org-context";
import { PRIORITIES } from "@/lib/issues";
import { useToast } from "@/lib/toast";
import { workArea } from "@/lib/work-area";
import { Choice, StageChoices, useBesideCell } from "./IssueCells";
import { useIssueFields } from "./IssuePage";
import { useProjectOptions } from "./IssueProjects";
import { useSprintOptions, useSprints } from "./IssueSprints";
import { PRIORITY_ICON } from "./IssuesToolbar";
import { useOpenView } from "./IssueViewTabs";
import "./issue-bulk.css";

/** The tasks on screen: every one of the view's, its groups', and the open groups' slots (`data-slot`) in order. */
interface Shown {
  issues: Issue[];
  ids: string[];
  groups: ReadonlyMap<string, string[]>;
  slots: string[];
}
const NOTHING: Shown = { issues: [], ids: [], groups: new Map(), slots: [] };
const NO_PICKS: ReadonlySet<string> = new Set();

/** A slot is a task's id, or its id and its group's where a task shows in several (`slotKey` in issue-drag.ts). */
const idOf = (slot: string) => slot.split("@")[0] as string;

/** What is picked, apart from React's tree: a box hears of its own task alone, so picking one draws no other row. */
function createPicks() {
  let picked = NO_PICKS;
  const listeners = new Set<() => void>();
  return {
    get: () => picked,
    set: (next: ReadonlySet<string>) => {
      if (next === picked) return;
      picked = next;
      for (const l of listeners) l();
    },
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
}

interface Bulk {
  picks: ReturnType<typeof createPicks>;
  show: (shown: Shown) => void;
  press: (slot: string, range: boolean) => void;
  pressGroups: (ids: string[]) => void;
}
/** Null for who may not change tasks: no box, no key and no bar. */
const BulkContext = createContext<Bulk | null>(null);

const nothing = () => () => {};
function usePicks<T extends string | number | boolean>(of: (picked: ReadonlySet<string>) => T): T {
  const picks = useContext(BulkContext)?.picks;
  const read = () => of(picks?.get() ?? NO_PICKS);
  return useSyncExternalStore(picks?.subscribe ?? nothing, read, read);
}

/** Where the page is: another project's board or view, my tasks or everyone's, the board or the list. */
function usePlace(orgId: string) {
  const view = useOpenView(orgId);
  const search = useRouterState({
    select: (s) => {
      const { project, scope, due } = s.location.search as { project?: string; scope?: string; due?: string };
      return [project, scope, due].join(" ");
    },
  });
  return `${orgId} ${view.id} ${view.layout} ${search}`;
}

/**
 * Several tasks picked on the board or the list, and the bar that changes them together. It stands around the page, so
 * what is picked outlives a change that leaves the view with no task for a moment. Another board or view starts with
 * none, and a task the view no longer shows (filtered out, moved away, deleted) is no longer picked.
 */
export function IssueBulkProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const edits = can(org, "post");
  const [shown, setShown] = useState(NOTHING);
  const selection = useSelection(shown.ids);
  const { picked, count, set, clear } = selection;
  const [picks] = useState(createPicks);
  const anchor = useRef<string | null>(null);
  const place = usePlace(org.id);
  const [at, setAt] = useState(place);
  if (place !== at) {
    setAt(place);
    clear();
  }
  const latest = useRef({ shown, picked });
  useLayoutEffect(() => {
    latest.current = { shown, picked };
    picks.set(picked);
  });
  // A task gone from the view doesn't come back picked with it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when what is shown changes
  useEffect(() => set(picked), [shown.ids]);

  const bulk = useMemo<Bulk | null>(() => {
    if (!edits) return null;
    const press = (slot: string, range: boolean) => {
      const { shown, picked } = latest.current;
      const next = new Set(picked);
      const id = idOf(slot);
      if (range && anchor.current) for (const s of rangeOf(shown.slots, anchor.current, slot)) next.add(idOf(s));
      else if (!next.delete(id)) next.add(id);
      anchor.current = slot;
      set(next);
    };
    const pressGroups = (ids: string[]) => {
      const { shown, picked } = latest.current;
      const all = ids.flatMap((g) => shown.groups.get(g) ?? []);
      const next = new Set(picked);
      const on = !all.every((id) => next.has(id));
      for (const id of all) on ? next.add(id) : next.delete(id);
      set(next);
    };
    return { picks, show: setShown, press, pressGroups };
  }, [edits, picks, set]);

  const open = useMemo(() => [...new Set(shown.slots.map(idOf))], [shown.slots]);
  const allOpen = open.every((id) => picked.has(id));
  /** The bar goes with the last pick: the focus goes back to the list, on the last task pressed. */
  const end = useCallback(() => {
    clear();
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      document
        .querySelector<HTMLElement>(`[data-slot="${anchor.current}"] [data-card]`)
        ?.focus({ preventScroll: true });
    });
  }, [clear]);

  const keys = useRef({ open, count, end });
  useLayoutEffect(() => {
    keys.current = { open, count, end };
  });
  useEffect(() => {
    if (!bulk) return;
    const onKey = (e: KeyboardEvent) => {
      const focus = document.activeElement;
      if (e.defaultPrevented || e.altKey || e.repeat || typingInField(focus) || document.querySelector(OPEN_LAYER))
        return;
      const { open, count, end } = keys.current;
      const key = e.key.toLowerCase();
      if (key === "escape" && count > 0) return end();
      if (!focus?.closest(".issues-body")) return;
      const slot = focus.closest<HTMLElement>("[data-slot]")?.dataset.slot;
      if (e.metaKey || e.ctrlKey) {
        if (key !== "a" || e.shiftKey) return;
        set(new Set(open));
      } else if (key === "x" && slot) bulk.press(slot, e.shiftKey);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [bulk, set]);

  const chosen = useMemo(() => shown.issues.filter((i) => picked.has(i.id)), [shown.issues, picked]);
  return (
    <BulkContext.Provider value={bulk}>
      {/* Before the board, which is the page's last box: it scrolls to its end (over-pages.css). */}
      {bulk && (
        <span className="ac-visually-hidden" aria-live="polite">
          {count > 0 && t("wiki.bulk.selected", { count })}
        </span>
      )}
      {children}
      {bulk && count > 0 && (
        <BulkBar
          label={t("vault.bulk.selection")}
          count={t("wiki.bulk.selected", { count })}
          selectAll={{
            label: t("wiki.bulk.selectAll"),
            checked: allOpen ? true : "indeterminate",
            onToggle: () => (allOpen ? end() : set(new Set([...picked, ...open]))),
          }}
          clear={{ label: t("threads.clearSelection"), onClear: end }}
          container={workArea()}
        >
          <BulkActions issues={chosen} onFailed={(ids) => set(new Set(ids))} />
        </BulkBar>
      )}
    </BulkContext.Provider>
  );
}

/**
 * What the board or the list shows, told to the bar, and what its box takes: Ctrl or ⌘ and a press on a task picks it,
 * where a plain one opens it; Shift and a press picks up to it once one is picked.
 */
export function useBulkArea(groups: readonly { id: string; items: Issue[] }[], folded: string[], repeats: boolean) {
  const bulk = useContext(BulkContext);
  const picking = usePicks((p) => p.size > 0);
  const issues = groups.flatMap((g) => g.items);
  // The groups are made on every render: what they hold says when they changed.
  const key = groups.map((g) => `${g.id}:${folded.includes(g.id)}:${g.items.map((i) => i.id)}`).join("|");
  const last = useRef<{ key: string; issues: Issue[] } | null>(null);
  useLayoutEffect(() => {
    if (!bulk) return;
    const was = last.current;
    if (was?.key === key && was.issues.length === issues.length && was.issues.every((i, n) => i === issues[n])) return;
    last.current = { key, issues };
    const byId = new Map(issues.map((i) => [i.id, i]));
    bulk.show({
      issues: [...byId.values()],
      ids: [...byId.keys()],
      groups: new Map(groups.map((g) => [g.id, g.items.map((i) => i.id)])),
      slots: groups
        .filter((g) => !folded.includes(g.id))
        .flatMap((g) => g.items.map((i) => (repeats ? `${i.id}@${g.id}` : i.id))),
    });
  });
  useEffect(
    () => () => {
      last.current = null;
      bulk?.show(NOTHING);
    },
    [bulk],
  );
  if (!bulk) return {};
  return {
    "data-picks": picking ? "on" : "off",
    onClickCapture: (e: MouseEvent) => {
      if (!e.metaKey && !e.ctrlKey && !(e.shiftKey && picking)) return;
      const slot = e.target instanceof Element && e.target.closest<HTMLElement>("[data-slot]")?.dataset.slot;
      if (!slot) return;
      e.preventDefault();
      e.stopPropagation();
      bulk.press(slot, e.shiftKey);
    },
  };
}

function PickCheck({ issue: i, on }: { issue: Issue; on: boolean }) {
  const { t } = useTranslation();
  const bulk = useContext(BulkContext);
  return (
    <Checkbox
      className="issue-pick"
      tabIndex={-1}
      checked={on}
      aria-label={t("threads.pick", { title: `#${i.number}` })}
      onClick={(e) => {
        e.preventDefault();
        const slot = e.currentTarget.closest<HTMLElement>("[data-slot]")?.dataset.slot;
        if (slot) bulk?.press(slot, e.shiftKey);
      }}
    />
  );
}

/** A row's box, over its number. It is off the Tab order, as the row's cells are: `x` presses it from the row. */
export function RowPick({ issue }: { issue: Issue }) {
  const on = usePicks((p) => p.has(issue.id));
  return useContext(BulkContext) && <PickCheck issue={issue} on={on} />;
}

/** What a picked card wears: a ring and its check, over the card, which isn't drawn again. */
export function CardPick({ issue }: { issue: Issue }) {
  const on = usePicks((p) => p.has(issue.id));
  if (!on) return null;
  return (
    <span className="issue-pickring">
      <PickCheck issue={issue} on />
    </span>
  );
}

/** A group's heading's note with the box that picks all its tasks, or takes them all off. */
export function useGroupPick() {
  const bulk = useContext(BulkContext);
  return (name: string, groups: { id: string; items: Issue[] }[], note?: ReactNode) =>
    bulk ? (
      <span className="issue-grouppick">
        {note}
        <GroupPick name={name} groups={groups} />
      </span>
    ) : (
      note
    );
}
function GroupPick({ name, groups }: { name: string; groups: { id: string; items: Issue[] }[] }) {
  const { t } = useTranslation();
  const bulk = useContext(BulkContext);
  const state = usePicks((p) => {
    const ids = groups.flatMap((g) => g.items);
    const on = ids.filter((i) => p.has(i.id)).length;
    return on === 0 ? false : on === ids.length ? true : "indeterminate";
  });
  return (
    <Checkbox
      className="issue-pick"
      checked={state as boolean | "indeterminate"}
      aria-label={t("threads.pick", { title: name })}
      onCheckedChange={() => bulk?.pressGroups(groups.map((g) => g.id))}
    />
  );
}

type Act = "stage" | "assignee" | "priority" | "sprint" | "label" | "fields" | "due" | "project" | "delete";
const ACT_ICON: Record<Act, IconName> = {
  stage: "stageProgress",
  assignee: "person",
  priority: "flag",
  sprint: "repeat",
  label: "pin",
  fields: "marker",
  due: "calendar",
  project: "layers",
  delete: "trash",
};
/** Under this the bar has no room for a button each: they fold into one menu. */
const NARROW = "(max-width: 1199px)";

/** Changes tasks and says how many, with the way back. The ones that failed are told and stay picked. */
function useBulkRun(onFailed: (ids: string[]) => void) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const bulk = useIssuesBulk(org.id);
  const { projects } = useSprints(org.id);
  /** Sends them; how many went through, and what to say of the others. */
  const send = async (writes: BulkWrite[]) => {
    const failed = await bulk.mutateAsync(writes);
    const ids = new Set(failed.map((f) => f.id));
    if (ids.size > 0) onFailed([...ids]);
    return {
      ids,
      done: writes.length - ids.size,
      why: ids.size
        ? `${t("missions.sessions.failed", { count: ids.size })}: ${errorText(t, failed[0]?.error, i18n.language)}`
        : undefined,
    };
  };
  const say = (text: string, { done, why }: Awaited<ReturnType<typeof send>>, undo?: () => void) => {
    if (done === 0) return why && toast.show(why, "error");
    toast.show(text, why ? "warning" : "info", undo && { label: t("issues.undo"), run: undo }, why);
  };
  const change = async (issues: Issue[], ...to: BulkChange[]) => {
    const steps = bulkSteps(issues, to, projects, Date.now());
    if (steps.length === 0) return;
    const sent = await send(steps.map((s) => s.write));
    const back = async () => {
      const undone = await send(steps.filter((s) => !sent.ids.has(s.write.id)).map((s) => s.back));
      if (undone.why) toast.show(undone.why, "error");
    };
    say(t("issues.bulkChanged", { count: sent.done }), sent, () => void back());
  };
  const remove = async (issues: Issue[]) => {
    const sent = await send(issues.map((i) => ({ id: i.id, patch: null })));
    say(t("drive.itemsDeleted", { count: sent.done }), sent);
  };
  return { change, remove };
}

function BulkActions({ issues, onFailed }: { issues: Issue[]; onFailed: (ids: string[]) => void }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const { projects } = useSprints(org.id);
  const narrow = useMatchMedia(NARROW);
  const { change, remove } = useBulkRun(onFailed);
  const [open, setOpen] = useState<{ act: Act; at: HTMLElement } | null>(null);
  const folded = useRef<HTMLSpanElement>(null);
  const wanted = useRef<Act | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const mine = issues.filter((i) => canDeleteIssue(org, i, me.user.id));
  // A field of a project's own is offered while one project of theirs has it, to its tasks.
  const inOnly = (ids: string[]) => (ids.length === 1 ? issues.filter((i) => i.project?.id === ids[0]) : null);
  const held = new Set(issues.map((i) => i.project?.id));
  const fielded = projects.filter((p) => held.has(p.projectId) && selectFields(p.fields).length > 0);
  const sprint = inOnly(bulkSprints(issues, projects).map((s) => s.project.id));
  const fields = inOnly(fielded.map((p) => p.projectId));
  const acts: Act[] = [
    "stage",
    "assignee",
    "priority",
    ...(sprint ? (["sprint"] as const) : []),
    "label",
    ...(fields ? (["fields"] as const) : []),
    "due",
    "project",
    ...(mine.length > 0 ? (["delete"] as const) : []),
  ];
  // A project's one field goes by its own name.
  const [field, ...more] = selectFields(fields ? fielded[0]?.fields : undefined);
  const nameOf = (act: Act) =>
    act === "delete"
      ? t("issues.delete.confirm")
      : act === "fields" && field && more.length === 0
        ? field.name
        : t(`issues.display.field.${act}`);
  const on = open?.act === "sprint" ? sprint : open?.act === "fields" ? fields : issues;
  return (
    <>
      {narrow ? (
        <span ref={folded}>
          <Menu
            side="top"
            label={t("agentHubWeb.editSelected")}
            trigger={<Button size="sm">{t("agentHubWeb.editSelected")}</Button>}
            // Its choices open once this menu is gone, or they would close with it.
            onClosed={() => {
              if (wanted.current && folded.current) setOpen({ act: wanted.current, at: folded.current });
              wanted.current = null;
            }}
          >
            {acts.map((act) => (
              <MenuItem
                key={act}
                icon={ACT_ICON[act]}
                danger={act === "delete"}
                onSelect={() => {
                  wanted.current = act;
                }}
              >
                {nameOf(act)}
              </MenuItem>
            ))}
          </Menu>
        </span>
      ) : (
        acts.map((act) => (
          <Button
            key={act}
            size="sm"
            variant="ghost"
            className={act === "delete" ? "ac-btn--danger" : undefined}
            aria-haspopup={["assignee", "label", "due", "delete"].includes(act) ? "dialog" : "menu"}
            onClick={(e) => setOpen({ act, at: e.currentTarget })}
          >
            {nameOf(act)}
          </Button>
        ))
      )}
      {open?.act === "delete" ? (
        <DeleteDialog
          count={mine.length}
          onClose={close}
          onDelete={() => {
            close();
            void remove(mine);
          }}
        />
      ) : (
        open &&
        on &&
        on.length > 0 && (
          <BulkEditor
            key={open.act}
            act={open.act}
            label={nameOf(open.act)}
            at={open.at}
            issues={on}
            total={issues.length}
            onChange={(...to) => void change(on, ...to)}
            onClose={close}
          />
        )
      )}
    </>
  );
}

function DeleteDialog({ count, onClose, onDelete }: { count: number; onClose: () => void; onDelete: () => void }) {
  const { t } = useTranslation();
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("deleteOrg.title", { name: t("taskManager.tasks", { count }) })}
      description={t("common.cantUndo")}
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogFooter>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="danger" onClick={onDelete}>
          {t("issues.delete.confirm")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

interface EditorProps {
  issues: Issue[];
  onChange: (...changes: BulkChange[]) => void;
}

/** One field's choices for all the tasks, the one they share marked, beside the button that opened them. */
function BulkEditor({
  act,
  label,
  at,
  total,
  onClose,
  ...rest
}: EditorProps & { act: Exclude<Act, "delete">; label: string; at: HTMLElement; total: number; onClose: () => void }) {
  const { t } = useTranslation();
  const place = useBesideCell(at);
  if (act === "due") return <DueChoice {...rest} place={place} onClose={onClose} />;
  if (act === "assignee" || act === "label") {
    const Marks = act === "assignee" ? AssigneeMarks : LabelMarks;
    return <Marks {...rest} label={label} place={place} onClose={onClose} />;
  }
  const { left: x, top: y, width, height } = place.current.getBoundingClientRect();
  // On the page's body: the bar blurs what is behind it, so a fixed point in it lands elsewhere.
  return createPortal(
    <MenuAt at={{ x, y, width, height }} label={label} onClose={onClose}>
      {rest.issues.length < total && (
        <MenuNote>
          {t("connectAi.team.progress", {
            n: rest.issues.length,
            total: t("taskManager.tasks", { count: total }),
          })}
        </MenuNote>
      )}
      {act === "stage" ? (
        <StageChoice {...rest} />
      ) : act === "project" ? (
        <ProjectChoice {...rest} />
      ) : act === "sprint" ? (
        <SprintChoice {...rest} />
      ) : act === "priority" ? (
        <PriorityChoice {...rest} />
      ) : (
        <FieldsChoice {...rest} />
      )}
    </MenuAt>,
    document.body,
  );
}

type Place = ReturnType<typeof useBesideCell>;

function DueChoice({ issues, onChange, place, onClose }: EditorProps & { place: Place; onClose: () => void }) {
  const { due } = useIssueFields(issues[0] as Issue);
  const value = commonOf(issues, (i) => i.dueDate) ?? null;
  const clear = () => onChange({ type: "due", dueDate: null });
  return (
    <DatePicker
      {...due}
      value={value}
      onChange={(dueDate) => onChange({ type: "due", dueDate })}
      onClear={clear}
      // Dates that differ: none is marked, and they can still all be taken off.
      footer={
        !value &&
        issues.some((i) => i.dueDate) && (
          <Button
            size="sm"
            variant="ghost"
            icon="close"
            onClick={() => {
              clear();
              onClose();
            }}
          >
            {due.labels.clear}
          </Button>
        )
      }
      placeBy={place}
      onClose={onClose}
    />
  );
}

function StageChoice({ issues, onChange }: EditorProps) {
  const { org } = useOrg();
  const { column } = useIssueFields(issues[0] as Issue);
  const columns = useIssueColumns(org.id).data;
  const value = commonOf(issues, (i) => i.columnId ?? columns?.find((c) => c.stage === i.status)?.id ?? null);
  const pick = (id: string) => {
    const to = columns?.find((c) => c.id === id);
    if (to) onChange({ type: "column", column: to });
  };
  return <StageChoices field={{ ...column, value: value ?? undefined, onChange: pick }} />;
}

function ProjectChoice({ issues, onChange }: EditorProps) {
  const value = commonOf(issues, (i) => i.project?.id ?? NO_PROJECT);
  return useProjectOptions(null, false).map((o) => (
    <Choice
      key={o.value}
      on={o.value === value}
      leading={"leading" in o ? o.leading : undefined}
      pick={() => onChange({ type: "project", projectId: o.value === NO_PROJECT ? null : o.value })}
    >
      {o.label}
    </Choice>
  ));
}

function SprintChoice({ issues, onChange }: EditorProps) {
  const value = commonOf(issues, (i) => i.sprint?.id ?? null);
  return useSprintOptions(issues[0] as Issue).map((o) => (
    <Choice
      key={o.id ?? ""}
      on={o.id === value}
      description={o.description}
      pick={() => onChange({ type: "sprint", sprintId: o.id })}
    >
      {o.label}
    </Choice>
  ));
}

function PriorityChoice({ issues, onChange }: EditorProps) {
  const { t } = useTranslation();
  const { org } = useOrg();
  // Their projects' scales differ, or some have none: the three levels every scale reads as.
  const { scales, levels } = bulkPriorities(issues, useSprints(org.id).projects);
  const scale = levels ? undefined : scales[0]?.scale;
  if (scale) {
    const value = commonOf(issues, (i) => ownPriority(i)?.id ?? null);
    return (
      <OptionChoices
        value={value}
        options={byUrgency(scale)}
        name={t("issues.form.priority")}
        pick={(option) => onChange({ type: "field", field: scale, option })}
      />
    );
  }
  const value = commonOf(issues, (i) => i.priority);
  return PRIORITIES.map((p: IssuePriority) => (
    <Choice
      key={p}
      on={p === value}
      leading={<Icon name={PRIORITY_ICON[p]} size={16} />}
      pick={() => onChange({ type: "priority", priority: p })}
    >
      {t(`issues.priority.${p}`)}
    </Choice>
  ));
}

function FieldsChoice({ issues, onChange }: EditorProps) {
  const { org } = useOrg();
  const fields = selectFields(useSprints(org.id).of(issues[0]?.project?.id)?.fields);
  return fields.map((field, n) => {
    const value = commonOf(issues, (i) => fieldValueOf(i, fieldKey(field.id)));
    return (
      <Fragment key={field.id}>
        {n > 0 && <MenuSeparator />}
        {fields.length > 1 && <MenuHeading>{field.name}</MenuHeading>}
        <OptionChoices
          value={value === "none" ? null : value}
          options={field.options}
          name={field.name}
          pick={(option) => onChange({ type: "field", field, option })}
        />
      </Fragment>
    );
  });
}

/** A project's own field's options, and none of them. `value` undefined: the tasks differ. */
function OptionChoices({
  value,
  options,
  name,
  pick,
}: {
  value: string | null | undefined;
  options: { id: string; name: string; color?: string }[];
  name: string;
  pick: (id: string | null) => void;
}) {
  const { t } = useTranslation();
  return [...options, null].map((o) => (
    <Choice
      key={o?.id ?? ""}
      on={(o?.id ?? null) === value}
      leading={<ColorDot color={o?.color} />}
      pick={() => pick(o?.id ?? null)}
    >
      {o?.name ?? t("issues.fields.none", { field: name })}
    </Choice>
  ));
}

type MarksProps = EditorProps & { label: string; place: Place; onClose: () => void };
interface MarkRow {
  key: string;
  name: string;
  sub?: string;
  leading: ReactNode;
}

function AssigneeMarks({ issues, onChange, ...rest }: MarksProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const counts = new Map(assigneeCounts(issues).map(({ who, count }) => [actorKey(who), count]));
  const rows = useMemberRows(query, undefined, new Set(counts.keys()) as Set<PickKey>, { me: true });
  return (
    <MarksPopover
      {...rest}
      counts={counts}
      total={issues.length}
      rows={rows.map((r) => ({
        ...r,
        leading: <ActorAvatar actor={{ type: r.kind, id: r.id }} size="sm" name={r.name} />,
      }))}
      query={query}
      onQuery={setQuery}
      searchLabel={t("newChannel.membersSearch")}
      empty={t("newChannel.membersEmpty", { q: query })}
      onMarks={(marks) =>
        onChange(
          ...marks.flatMap(([key, add]) => {
            const who = actorFromKey(key);
            return who ? [{ type: "assignee" as const, who, add }] : [];
          }),
        )
      }
    />
  );
}

const LabelDot = ({ color }: { color?: string }) => (
  <span className="issue-markdot">
    <ColorDot color={color} />
  </span>
);

function LabelMarks({ issues, onChange, ...rest }: MarksProps) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const [query, setQuery] = useState("");
  const [made, setMade] = useState<string[]>([]);
  // Only a project they all share says the colors and names GitHub gives its labels.
  const fields = useSprints(org.id).of(commonOf(issues, (i) => i.project?.id ?? null))?.fields;
  const typed = labelOf(query);
  const tasks = useIssues(org.id).data ?? [];
  const choices = labelChoices(fields, [...tasks, ...issues, { labels: made }]);
  const rows: MarkRow[] = choices
    .filter((c) => c.name.toLowerCase().includes(typed))
    .map((c) => ({ key: c.id, name: c.name, leading: <LabelDot color={c.color} /> }));
  const isNew = typed !== "" && !choices.some((c) => c.id === typed);
  if (isNew)
    rows.push({
      key: typed,
      name: t("issues.labels.create", { label: typed }),
      leading: <Icon name="plus" size={16} />,
    });
  return (
    <MarksPopover
      {...rest}
      counts={new Map(labelCounts(issues).map((l) => [l.label, l.count]))}
      total={issues.length}
      rows={rows}
      query={query}
      onQuery={setQuery}
      searchLabel={t("issues.labels.placeholder")}
      empty={t("issues.slice.noLabel")}
      onMark={(key) => {
        if (key !== typed || !isNew) return;
        setMade([...made, key]);
        setQuery("");
      }}
      onMarks={(marks) => onChange(...marks.map(([label, add]) => ({ type: "label" as const, label, add })))}
    />
  );
}

/**
 * A box for each person or label: on all the tasks, on none, or on some (a dash), which stays as it is until it is
 * pressed. What was marked is saved as it closes, in one change: boxes saved one by one would put someone on every task
 * on the way to taking them off.
 */
function MarksPopover({
  label,
  place,
  onClose,
  counts,
  total,
  rows,
  query,
  onQuery,
  searchLabel,
  empty,
  onMark,
  onMarks,
}: {
  label: string;
  place: Place;
  onClose: () => void;
  /** How many of the tasks have each. */
  counts: ReadonlyMap<string, number>;
  total: number;
  rows: MarkRow[];
  query: string;
  onQuery: (query: string) => void;
  searchLabel: string;
  empty: string;
  onMark?: (key: string) => void;
  onMarks: (marks: [key: string, add: boolean][]) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [marks, setMarks] = useState<ReadonlyMap<string, boolean>>(new Map());
  // The ones they have as it opens come first, and keep their place while boxes change.
  const [first] = useState(() => new Set(counts.keys()));
  const sorted = [...rows].sort((a, b) => Number(first.has(b.key)) - Number(first.has(a.key)));
  const markFor = (key: string) => markOf(counts.get(key) ?? 0, total);
  const press = (key: string) => {
    const was = markFor(key);
    const to = nextMark(was, marks.get(key) ?? was);
    const next = new Map(marks);
    if (to === was || to === "indeterminate") next.delete(key);
    else next.set(key, to);
    setMarks(next);
    onMark?.(key);
  };
  const done = () => {
    onClose();
    if (marks.size > 0) onMarks([...marks]);
  };
  return (
    <Popover
      open
      onOpenChange={(open) => !open && done()}
      label={label}
      side="top"
      className="issue-cellpop"
      placeBy={place}
      trigger={<span hidden />}
    >
      <div className="people-picker">
        <SearchField
          size="sm"
          aria-label={searchLabel}
          placeholder={searchLabel}
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onClear={() => onQuery("")}
          clearLabel={t("filters.clearSearch")}
        />
        <ScrollArea className="people-picker__results" role="region" aria-label={label}>
          {sorted.length === 0 && <p className="small muted">{empty}</p>}
          {sorted.map((r) => (
            <label key={r.key} htmlFor={`${id}${r.key}`} className="scope-row">
              <Checkbox
                id={`${id}${r.key}`}
                checked={marks.get(r.key) ?? markFor(r.key)}
                onCheckedChange={() => press(r.key)}
              />
              {r.leading}
              <span className="scope-row__text">
                <span>{r.name}</span>
                {r.sub && <span className="small muted">{r.sub}</span>}
              </span>
            </label>
          ))}
        </ScrollArea>
        <Button size="sm" variant="primary" onClick={done}>
          {t("issues.assignees.done")}
        </Button>
      </div>
    </Popover>
  );
}
