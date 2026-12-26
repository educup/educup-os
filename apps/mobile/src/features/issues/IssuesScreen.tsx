import {
  type Issue,
  type IssueColumn,
  type IssueSort,
  type ProjectSprints,
  type UnreadTask,
  useIssueColumns,
  useIssueProjects,
  useIssueSprints,
  useIssues,
  usePrivateBoard,
  useProjectIndicator,
  useUnreadTasks,
} from "@agenteschat/client";
import { dueLabel } from "@agenteschat/client/lib/format";
import { githubFilters, githubStateKey } from "@agenteschat/client/lib/github-filters";
import { githubLinkLabel } from "@agenteschat/client/lib/github-link";
import { dueToday } from "@agenteschat/client/lib/home";
import { ownPriority, selectFields, urgencies } from "@agenteschat/client/lib/issue-fields";
import { liveProjectFilter, NO_PROJECT } from "@agenteschat/client/lib/issue-projects";
import {
  freeSorts,
  sortDirection,
  sortIssues,
  sortName,
  sortReads,
  withFirstSort,
} from "@agenteschat/client/lib/issue-sorts";
import { assigneeNames, unreadElsewhere } from "@agenteschat/client/lib/issues";
import {
  issueInView,
  issueSliceKeys,
  SPRINT_FILTERS,
  sliceCounts,
  viewFor,
  withMine,
} from "@agenteschat/client/lib/issues-view";
import { can } from "@agenteschat/client/lib/permissions";
import { projectSync } from "@agenteschat/client/lib/project-sync";
import { type SprintMark, sprintDates, sprintMarks } from "@agenteschat/client/lib/sprints";
import { STAGE_COLOR, taskColors } from "@agenteschat/client/lib/task-colors";
import { bodyTones } from "@agenteschat/ui/agent/engine";
import { useLocalSearchParams } from "expo-router";
import { createContext, Fragment, memo, useCallback, useContext, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, type ScrollViewInstance, StyleSheet, View } from "react-native";
import Animated, { FadeIn, FadeOut, LayoutAnimationConfig, LinearTransition } from "react-native-reanimated";
import { useOrg } from "@/providers/org";
import {
  EmptyState,
  Filters,
  GroupedRow,
  type HeaderAction,
  type HeaderMenuItem,
  Icon,
  LIST_PREVIEW,
  ListRow,
  Locked,
  RefreshControl,
  Refreshing,
  SCREEN_X,
  SearchField,
  SectionHeader,
  Segmented,
  SkeletonList,
  Text,
  textLineOf,
  useFontScale,
  useReducedMotion,
  useRevealCount,
} from "@/ui";
import { mediaRowAxis } from "@/ui/media-row";
import { router } from "@/ui/navigation";
import { useContentWidth, useReadableSide } from "@/ui/pane";
import { useRowDirectory } from "../chat/row-data";
import { mayCreate } from "../new/logic";
import { chooseAction } from "../settings/parts";
import { Face } from "../shared/Face";
import { FirstUse, LoadFailed, NoResults } from "../shared/FirstUse";
import { useColors, useMeId, useOrgId, usePullRefresh } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { PushedLargeTitle } from "../shared/PushedLargeTitle";
import { MentionCount } from "../shared/parts";
import { SheetHostProvider, useSheet } from "../shared/SheetHost";
import { CONTEXTUAL, useSelectionBar } from "../shared/useSelectionBar";
import { TaskViewRow, useTaskViews } from "./IssueViews";
import {
  type BoardColumn,
  columnOfIssue,
  isFiltered,
  issueBoard,
  lookOf,
  NO_FILTERS,
  pickedTasks,
  type QuickField,
  searchTasks,
  sprintSections,
  taskListSections,
  tasksShown,
  taskTitleText,
  togglePicked,
} from "./logic";
import { PrivateIssue } from "./PrivateIssue";
import { ProjectGitHub } from "./ProjectGitHub";
import {
  AssigneeFace,
  BoardCard,
  Colors,
  ColumnHeader,
  PickMark,
  ProjectDot,
  ProjectName,
  PropChip,
  StateWords,
  TaskChips,
  useCardState,
  useColumnLabel,
} from "./parts";
import { openTaskPick } from "./pick";
import { useCopyTaskLink, useDeleteTask } from "./pickers";
import { TaskFieldPick, TaskQuickSheet } from "./TaskActions";
import { TaskBulkBar, useTaskBulk } from "./TaskBulkBar";
import { type TaskActs, useTaskPress } from "./task-press";

/** Cards and rows whose agent moves (a long list stays light). */
const LIVE_CARDS = 8;
const COLUMN_GAP = 12;
/** How much of the next column shows at the edge. */
const PEEK = 41;
/** The check in the rows' lead column (`LIST_AVATAR`), where a face sits in the app's other lists. */
const CHECK = 24;

type TaskView = "list" | "board";
const NO_SPRINTS: ProjectSprints[] = [];

/**
 * Tasks, pushed from Você, under one header in both views: the system's large title on iOS (drawn on Android), as
 * Drive's (`PushedLargeTitle`), the "+" for a new task in its bar. First under the title the views, Lista and Quadro,
 * on one segmented control that stays where it is when the view changes (with the project chip under it once the
 * workspace has projects); then Lista's search or Quadro's stages.
 *
 * Lista (the default): one list by state, "Para você" first, in the app's list rows: the check in the lead column
 * (green once done), the title on two lines at most, who has it (an agent alive while it works) and its one state or
 * its due date in words. Quadro: the stages side by side, swiped one at a time with the next one showing at the edge,
 * the stage chips over them with their counts; custom board columns show as headers, each of A fazer's with "+" for a
 * task in it. A column is as long as its cards and the page scrolls as Lista does, folding the large title into the
 * bar: one header and one pull to refresh in both views (a column scrolling on its own would leave the large title
 * standing over it, and a second scroll under the page's). Switching views is a choice made often: it doesn't animate
 * beyond the control's own slide. The project chip opens its pushed picker; both views then show only that project's
 * tasks (or those with none), which the server filters, and a new task starts in it. Beside it, GitHub's mark with how
 * that project syncs, then whose tasks to look at,
 * one person or agent at a time with how many each has (the web's "Slice by"), and in a workspace with sprints which
 * ones, and Lista by sprint; then the order inside each group. Columns and
 * a project's own sprints are edited on the web. A named view (ADR 0333) sets all of that at once, and what is picked then
 * is a change to it, the person's own until they save it.
 *
 * For who may change tasks, holding one opens its quick changes (`TaskQuickSheet`), and Selecionar, there or in "…",
 * picks several to change together from the bar at the foot (`TaskBulkBar`): the title then says how many.
 */
export function IssuesScreen() {
  return (
    <SheetHostProvider>
      <Tasks />
    </SheetHostProvider>
  );
}

function Tasks() {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const all = useIssues(orgId);
  const known = useIssueProjects(orgId).data?.projects;
  const projects = known ?? [];
  const [ownView, setView] = useState<TaskView>("list");
  const views = useTaskViews();
  const { named, own } = views;
  // The open view's: "" for every task, a project's id, or `none`. One deleted while it was picked: every task again.
  const shown = known ? liveProjectFilter(known, own.project) : own.project;
  const setFilter = (project: string) => views.change({ project });
  const privateBoard = usePrivateBoard(orgId, projects.find((p) => p.id === shown)?.id, (key) =>
    t(key as "githubApp.pickTask"),
  );
  const project = projects.find((p) => p.id === shown);
  // Home's "Due today" opens on my tasks alone, over whatever view is open, until someone else's are asked for.
  const todayOnly = useLocalSearchParams<{ due?: string }>().due === "today";
  const provider = own.github;
  const issues = useIssues(orgId, provider, shown, { mine: todayOnly, enabled: !views.loading });
  // With "Assigned to me", mine are read apart too: the whole list stops at the latest ones.
  const toMe = own.assignedToMe && !todayOnly;
  const myTasks = useIssues(orgId, provider, shown, { mine: true, enabled: toMe && !views.loading });
  const githubOptions = useMemo(() => githubFilters(all.data ?? [], provider, t), [all.data, provider, t]);
  const pickGithub = async () => {
    const value = await pickOne({
      title: t("common.githubFilter"),
      value: provider || "all",
      search: true,
      options: [
        { key: "all", label: t("issues.projects.all") },
        ...githubOptions.map((o) => ({ key: o.value, label: o.label })),
      ],
    });
    if (value) views.change({ github: value === "all" ? "" : value });
  };
  const columns = useIssueColumns(orgId);
  const pull = usePullRefresh(() => Promise.all([issues.refetch(), columns.refetch(), toMe && myTasks.refetch()]));
  const { org } = useOrg();
  const mayNew = mayCreate(org, "task");
  const manager = can(org, "manage_connectors") && can(org, "post") && !project?.archived;
  const indicator = useProjectIndicator(orgId, project?.id, manager);
  const sync = project ? projectSync(manager, indicator, privateBoard) : null;

  const openNew = () =>
    project && !project.archived
      ? router.push({ pathname: "/issues/new", params: { project: project.id } })
      : router.push("/issues/new");
  const pickProject = () => {
    openTaskPick({ what: "projectFilter", value: shown, apply: setFilter });
    router.push("/issues/pick");
  };
  // Existing projects still need the project picker for private GitHub access before the first task.
  const empty = all.isSuccess && (all.data ?? []).length === 0 && projects.length === 0;
  const dir = useRowDirectory();
  const projectSprints = useIssueSprints(orgId).data ?? NO_SPRINTS;
  const marks = useMemo(() => sprintMarks(projectSprints), [projectSprints]);
  const ranks = useMemo(() => urgencies(projectSprints), [projectSprints]);
  const colors = useMemo(() => taskColors(projectSprints), [projectSprints]);
  const planned = projectSprints.some((p) => p.sprints.length > 0);
  const [ownSprint, setSprint] = useState<(typeof SPRINT_FILTERS)[number] | "">("");
  const [ownBySprint, setBySprint] = useState(false);
  const look = useMemo(
    () =>
      lookOf(named, {
        board: ownView === "board",
        bySprint: ownBySprint,
        sprint: planned ? ownSprint : "",
        assignees: own.assignees,
        assignedToMe: own.assignedToMe,
        sorts: own.sorts,
        project: own.project,
        github: own.github,
      }),
    [named, ownView, ownBySprint, planned, ownSprint, own],
  );
  const view: TaskView = look.layout;
  const bySprint = look.group === "sprint";
  const filtered = useMemo(() => {
    const found = toMe ? withMine(issues.data ?? [], myTasks.data ?? []) : (issues.data ?? []);
    // Before whose they are, so the picker of people counts everyone's. The phone's own lists leave canceled ones out.
    const wanted = { ...look, assignees: [], assignedToMe: false, showCanceled: named ? look.showCanceled : true };
    return (todayOnly ? dueToday(found, new Date()) : found).filter((i) =>
      issueInView(i, [], wanted, undefined, marks),
    );
  }, [issues.data, myTasks.data, toMe, todayOnly, look, named, marks]);
  const meId = useMeId();
  const whose = useMemo(() => viewFor(look, meId).assignees, [look, meId]);
  const list = useMemo(
    () =>
      whose.length > 0
        ? filtered.filter((i) => issueSliceKeys(i, "assignee").some((key) => whose.includes(key)))
        : filtered,
    [filtered, whose],
  );
  const [q, setQ] = useState("");
  const {
    acts,
    asked,
    picked: marked,
    selecting,
    setPicked: setMarked,
    stop,
  } = useTaskPicking(mayNew, projectSprints, `${shown} ${views.openId}`);
  const chosen = useMemo(() => pickedTasks(list, marked ?? NONE_PICKED), [list, marked]);
  const bulk = useTaskBulk((ids) => setMarked(new Set(ids)));
  const visible = useMemo(
    () => (selecting ? tasksShown(list, { view, query: q, bySprint: bySprint && planned, meId }) : []),
    [selecting, list, view, q, bySprint, planned, meId],
  );
  const allPicked = visible.length > 0 && visible.every((i) => marked?.has(i.id));
  const chosenTitle = chosen.length ? t("wiki.bulk.selected", { count: chosen.length }) : t("wiki.bulk.select");
  const pickAll: HeaderAction = {
    icon: "checkc",
    sf: "checkmark.circle",
    label: t(allPicked ? "threads.clearSelection" : "wiki.bulk.selectAll"),
    disabled: bulk.busy || visible.length === 0,
    onPress: () => setMarked(new Set(allPicked ? [] : [...chosen, ...visible].map((i) => i.id))),
  };
  const menu: HeaderMenuItem[] = [
    { icon: "checkc", sf: "checkmark.circle", label: t("wiki.bulk.select"), onPress: () => setMarked(new Set()) },
  ];
  const more: HeaderAction = {
    icon: "more",
    sf: "ellipsis",
    label: t("mobile.issues.more"),
    menu,
    onPress: () => chooseAction(t("mobile.issues.title"), menu, t("common.cancel")),
  };
  const whoName = (key: string) => {
    const [type, id] = key.split(":");
    return id && (type === "person" || type === "agent") ? dir.nameOf({ type, id }) : t("issues.noAssignee");
  };
  const sprintName = (key: string) => {
    const from = SPRINT_FILTERS.find((s) => s === key);
    if (from) return t(`issues.sprints.${from}`);
    return projectSprints.flatMap((p) => p.sprints).find((s) => s.id === key)?.name ?? t("issues.sprints.label");
  };
  const onlyMe = todayOnly || look.assignedToMe;
  const pickWho = async () => {
    const counts = sliceCounts(filtered, "assignee");
    for (const key of look.assignees) if (!counts.has(key)) counts.set(key, 0);
    const keys = [...counts.keys()].sort(
      (a, b) => Number(a === "none") - Number(b === "none") || whoName(a).localeCompare(whoName(b), i18n.language),
    );
    const value = await pickOne({
      title: t("issues.form.assignee"),
      value: onlyMe ? "me" : (look.assignees[0] ?? "all"),
      options: [
        { key: "all", label: t("mobile.issues.everyone"), value: String(filtered.length) },
        ...(meId
          ? [
              {
                key: "me",
                label: t("issues.assignedToMe"),
                value: String(counts.get(`person:${meId}`) ?? 0),
                leading: { kind: "person", userId: meId } as const,
              },
            ]
          : []),
        ...keys.map((key) => {
          const [type, id = ""] = key.split(":");
          return {
            key,
            label: whoName(key),
            value: String(counts.get(key) ?? 0),
            leading:
              type === "person"
                ? ({ kind: "person", userId: id } as const)
                : type === "agent"
                  ? ({ kind: "agent", agentId: id } as const)
                  : ({ kind: "icon", name: "person" } as const),
          };
        }),
      ],
    });
    if (!value) return;
    if (todayOnly) router.setParams({ due: "" });
    views.change({ assignees: value === "all" || value === "me" ? [] : [value], assignedToMe: value === "me" });
  };
  const pickSprint = async () => {
    const value = await pickOne({
      title: t("issues.sprints.label"),
      value: look.sprints[0] ?? "all",
      options: [
        { key: "all", label: t("mobile.issues.allSprints") },
        ...SPRINT_FILTERS.map((s) => ({ key: s, label: t(`issues.sprints.${s}`) })),
      ],
    });
    if (!value) return;
    const sprint = SPRINT_FILTERS.find((s) => s === value) ?? "";
    if (named) views.change({ sprints: sprint ? [sprint] : [] });
    else setSprint(sprint);
  };
  // Every rule of the order, of which this screen changes the first.
  const { sorts } = look;
  const setSorts = (next: IssueSort[]) => views.change({ sorts: next });
  const [rule] = sorts;
  const ownFields = useMemo(
    () => projectSprints.filter((p) => !project || p.projectId === project.id).flatMap((p) => selectFields(p.fields)),
    [projectSprints, project],
  );
  const order = useMemo(() => {
    const reads = sortReads({
      columns: columns.data ?? [],
      projects: projectSprints,
      name: dir.nameOf,
      locale: i18n.language,
    });
    return (items: Issue[]) => sortIssues(items, sorts, reads);
  }, [columns.data, projectSprints, dir, i18n.language, sorts]);
  const pickSort = async () => {
    const choices = [...(rule ? [rule.by] : []), ...freeSorts(rule ? [rule] : [], planned, ownFields)];
    const value = await pickOne({
      title: t("issues.display.sort"),
      value: rule?.by ?? "manual",
      options: [
        { key: "manual", label: t("issues.display.order.manual") },
        ...choices.map((by) => ({ key: by, label: sortName(t, by, ownFields) })),
      ],
    });
    if (value === "manual") setSorts([]);
    const by = choices.find((c) => c === value);
    if (by && by !== rule?.by) setSorts(withFirstSort(sorts, by));
  };
  const pickGroup = async () => {
    const value = await pickOne({
      title: t("issues.display.group"),
      value: bySprint ? "sprint" : "stage",
      options: (["stage", "sprint"] as const).map((g) => ({ key: g, label: t(`issues.display.by.${g}`) })),
    });
    if (!value) return;
    if (named) views.change({ group: value === "sprint" ? "sprint" : "stage" });
    else setBySprint(value === "sprint");
  };
  return (
    <PushedLargeTitle
      title={selecting ? chosenTitle : todayOnly ? t("home.layout.dueToday") : t("mobile.issues.title")}
      {...(selecting
        ? {
            actions: [pickAll],
            ...(CONTEXTUAL ? {} : { action: { label: t("common.cancel"), onPress: stop, opens: true } }),
          }
        : {
            ...(mayNew
              ? {
                  actions: [
                    { icon: "plus", sf: "plus", label: t("mobile.issues.new"), onPress: openNew },
                    ...(list.length > 0 ? [more] : []),
                  ],
                }
              : {}),
          })}
      bottomInset={selecting ? 96 : 24}
      dock={selecting ? <TaskBulkBar tasks={chosen} bulk={bulk} onDeleted={stop} /> : null}
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
    >
      {asked ? <TaskFieldPick key={asked.key} issue={asked.issue} field={asked.field} /> : null}
      {all.isLoading || views.loading ? (
        // Loading: the rows' own shape, never a spinner.
        <SkeletonList rows={4} />
      ) : all.isError && !all.data ? (
        <LoadFailed onRetry={() => void all.refetch()} size="page" />
      ) : empty ? (
        <>
          {can(org, "post") && <GroupedRow label={t("issues.projects.label")} onPress={pickProject} />}
          <FirstUse place="tasks" acts={mayNew} label={t("mobile.issues.new")} onPress={openNew} />
        </>
      ) : (
        <>
          <View style={styles.views}>
            <Segmented
              wide
              size="page"
              items={[
                { key: "list", label: t("mobile.issues.viewList") },
                { key: "board", label: t("mobile.issues.viewBoard") },
              ]}
              value={view}
              onChange={(k) => (named ? views.change({ layout: k as TaskView }) : setView(k as TaskView))}
            />
            {/* One row of chips, wrapping: the view first, then what it holds. */}
            <TaskViewRow at={views} look={look}>
              {projects.length > 0 || can(org, "post") ? (
                <PropChip
                  label={t("issues.projects.label")}
                  value={project?.name ?? t(shown === NO_PROJECT ? "issues.projects.none" : "issues.projects.all")}
                  {...(shown ? { leading: <ProjectDot color={project?.color} /> } : { icon: "issue" as const })}
                  onPress={pickProject}
                />
              ) : null}
              {sync ? <ProjectGitHub sync={sync} onSettings={manager ? pickProject : undefined} /> : null}
              <PropChip
                label={t("issues.form.assignee")}
                value={
                  [...(onlyMe ? [t("issues.assignedToMe")] : []), ...look.assignees.map(whoName)].join(", ") ||
                  t("mobile.issues.everyone")
                }
                icon="person"
                onPress={() => void pickWho()}
              />
              {planned ? (
                <PropChip
                  label={t("issues.sprints.label")}
                  value={look.sprints.map(sprintName).join(", ") || t("mobile.issues.allSprints")}
                  icon="calendar"
                  onPress={() => void pickSprint()}
                />
              ) : null}
              {planned && view === "list" ? (
                <PropChip
                  label={t("issues.display.group")}
                  value={t(`mobile.issues.by.${bySprint ? "sprint" : "stage"}`)}
                  icon="list"
                  onPress={() => void pickGroup()}
                />
              ) : null}
              {githubOptions.length > 0 ? (
                <PropChip
                  label={t("issues.github.label")}
                  value={githubOptions.find((o) => o.value === provider)?.label ?? t("issues.projects.all")}
                  icon="link"
                  onPress={() => void pickGithub()}
                />
              ) : null}
              <PropChip
                label={t("issues.display.sort")}
                value={
                  rule ? sorts.map((s) => sortName(t, s.by, ownFields)).join(", ") : t("issues.display.order.manual")
                }
                icon="swap"
                onPress={() => void pickSort()}
              />
              {rule ? (
                <PropChip
                  label={sortName(t, rule.by, ownFields)}
                  value={sortDirection(t, rule)}
                  icon={rule.desc ? "down" : "up"}
                  onPress={() => setSorts([{ ...rule, desc: !rule.desc }, ...sorts.slice(1)])}
                />
              ) : null}
            </TaskViewRow>
          </View>
          {privateBoard?.actions.canCreate && !privateBoard.actions.active && (
            <GroupedRow label={t("githubApp.private_create")} onPress={() => privateBoard.actions.open()} />
          )}
          {privateBoard?.actions.active && (
            <ScrollView>
              <PrivateIssue actions={privateBoard.actions} />
            </ScrollView>
          )}
          {privateBoard?.actions.outcome !== undefined && (
            <Text>{t(privateBoard.actions.outcome ? "githubApp.privateDone" : "githubApp.privateFailed")}</Text>
          )}
          {privateBoard && (
            <ScrollView horizontal>
              {privateBoard.items.map((i) => (
                <View key={i.id} style={styles.project}>
                  <Text>{i.title}</Text>
                  {privateBoard.actions.canRead(i) &&
                    !privateBoard.actions.active &&
                    privateBoard.statuses
                      ?.filter((o) => o.name !== i.status)
                      .map((o) => {
                        const column = columns.data?.find((c) => c.id === o.column);
                        return (
                          <GroupedRow
                            key={o.id}
                            label={column ? (column.name ?? t(`issues.status.${column.stage}`)) : o.name}
                            onPress={() => privateBoard.actions.move(i, o.id)}
                          />
                        );
                      })}
                  {privateBoard.actions.canRead(i) && !privateBoard.actions.active && (
                    <GroupedRow label={t("githubApp.privateDetails")} onPress={() => privateBoard.actions.open(i)} />
                  )}
                  <Text>
                    {i.repository} {i.status}
                  </Text>
                </View>
              ))}
            </ScrollView>
          )}
          {/* A project just picked loads under the views, which stay where they are. */}
          {issues.isLoading ? (
            <SkeletonList rows={4} />
          ) : issues.isError && !issues.data ? (
            <LoadFailed onRetry={() => void issues.refetch()} size="panel" />
          ) : (
            <Refreshing busy={issues.isPlaceholderData} label={t("common.loading")}>
              <Colors value={colors}>
                <Picking value={{ acts, picked: marked }}>
                  <Locked when={bulk.busy}>
                    {view === "board" ? (
                      <Board issues={list} order={order} columns={columns.data ?? []} mayNew={mayNew} project={shown} />
                    ) : (
                      <TaskList
                        issues={list}
                        order={order}
                        q={q}
                        setQ={setQ}
                        project={shown}
                        columns={columns.data ?? []}
                        marks={bySprint && planned ? marks : null}
                        ranks={ranks}
                        narrowed={Boolean(shown) || isFiltered(look)}
                        onAll={() => {
                          if (named && isFiltered(look)) return views.change(NO_FILTERS);
                          views.change({ project: "", github: "", assignees: [], assignedToMe: false });
                          setSprint("");
                        }}
                      />
                    )}
                  </Locked>
                </Picking>
              </Colors>
            </Refreshing>
          )}
        </>
      )}
    </PushedLargeTitle>
  );
}

const NONE_PICKED: ReadonlySet<string> = new Set();

/** What the rows and cards may do, and which are picked; null while none are being picked. */
const Picking = createContext<{ acts: TaskActs | null; picked: ReadonlySet<string> | null }>({
  acts: null,
  picked: null,
});

/**
 * Holding a task and picking several, for who may change tasks (`may`). `acts` stays the same object as tasks change,
 * so a row is drawn again only when its own task is. `place`: the project and the view that are open. Another one starts
 * with nothing picked.
 */
function useTaskPicking(may: boolean, plans: readonly ProjectSprints[], place: string) {
  const sheet = useSheet();
  const copy = useCopyTaskLink();
  const deleting = useDeleteTask();
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const [asked, setAsked] = useState<{ key: number; issue: Issue; field: QuickField } | null>(null);
  const [at, setAt] = useState(place);
  if (place !== at) {
    setAt(place);
    setPicked(null);
  }
  const selecting = may && picked !== null;
  const stop = useCallback(() => setPicked(null), []);
  useSelectionBar(selecting, stop);
  // The latest of what the rows call, read as they call it.
  const latest = useRef({ copy, remove: deleting.ask });
  latest.current = { copy, remove: deleting.ask };
  const mayDelete = deleting.may;
  const acts = useMemo<TaskActs | null>(() => {
    if (!may) return null;
    const select = (id: string) => setPicked(new Set([id]));
    return {
      plans,
      hold: (issue) => sheet.open(<TaskQuickSheet issue={issue} onSelect={select} />),
      change: (issue, field) => setAsked((was) => ({ key: (was?.key ?? 0) + 1, issue, field })),
      copy: (issue) => latest.current.copy(issue),
      select,
      toggle: (id) => setPicked((now) => togglePicked(now ?? NONE_PICKED, id)),
      mayDelete,
      remove: (issue) => latest.current.remove(issue),
    };
  }, [may, plans, sheet, mayDelete]);
  return { acts, asked, picked: selecting ? picked : null, selecting, setPicked, stop };
}

/**
 * Lista: the search, then the sections ("Para você", Em andamento, Em revisão, A fazer, Feitas hoje). A search or a
 * project with nothing in it says so, with the way to clear it.
 */
/** Each task's unread replies and mentions of me (ADR 0145), read once for a whole view, never by each card or row. */
function useUnreadByTask() {
  const list = useUnreadTasks(useOrgId()).data;
  const byTask = useMemo(() => {
    const map = new Map<string, UnreadTask>();
    for (const u of list ?? []) if (!map.has(u.issueId)) map.set(u.issueId, u);
    return map;
  }, [list]);
  return { list, byTask };
}

/**
 * The tasks Tarefas' count stands for that the view under it doesn't show (another project's, a canceled one, one
 * finished before today), first, so the count always leads to them.
 */
function UnreadElsewhere({ unread, shown }: { unread: UnreadTask[] | undefined; shown: string[] }) {
  const { t } = useTranslation();
  const c = useColors();
  const tasks = unreadElsewhere(unread, shown);
  if (tasks.length === 0) return null;
  return (
    <>
      <SectionHeader title={t("mobile.issues.unreadElsewhere")} count={tasks.length} />
      {tasks.map((u, n) => {
        const title = taskTitleText(u.title);
        const words = t("shell.unread", { count: u.unread });
        return (
          <ListRow
            key={u.issueId}
            divider={n > 0}
            leading={<Icon name="chat" size={CHECK} color={c.ink} />}
            leadingSize={CHECK}
            title={title}
            titleLines={2}
            sub={`#${u.number} · ${words}`}
            unread
            {...(u.mentions > 0 ? { trailing: <MentionCount count={u.mentions} /> } : { dot: true })}
            accessibilityRole="button"
            accessibilityLabel={[title, words, u.mentions > 0 ? t("shell.unreadMentions", { count: u.mentions }) : null]
              .filter(Boolean)
              .join(", ")}
            onPress={() => router.push(`/issues/${u.number}`)}
          />
        );
      })}
    </>
  );
}

function TaskList({
  issues,
  order,
  q,
  setQ,
  project,
  columns,
  marks,
  ranks,
  narrowed,
  onAll,
}: {
  issues: Issue[];
  /** What is searched for: the screen's, which "select all" follows. */
  q: string;
  setQ: (q: string) => void;
  /** A section's tasks in the order the person chose. */
  order: (items: Issue[]) => Issue[];
  /** The project filter: "" for every task. */
  project: string;
  columns: IssueColumn[];
  /** By sprint, with where each is from today; null: by state. */
  marks: ReadonlyMap<string, SprintMark> | null;
  /** How urgent each option of a project's own scale is. */
  ranks: ReadonlyMap<string, number>;
  /** A project, a person or a sprint is picked. */
  narrowed: boolean;
  onAll: () => void;
}) {
  const { t, i18n } = useTranslation();
  const columnLabel = useColumnLabel();
  const meId = useMeId();
  const { acts, picked } = useContext(Picking);
  const query = q.trim();
  const sections = useMemo(() => {
    const shown = searchTasks(issues, query);
    if (!marks)
      return taskListSections(shown, meId).map((s) => ({
        ...s,
        items: order(s.items),
        title: t(`mobile.issues.list.${s.key}`),
        note: "",
      }));
    return sprintSections(shown, ranks ?? undefined).map(({ key, sprint, items }) => ({
      key,
      items: order(items),
      title: sprint?.name ?? t("issues.sprints.none"),
      note: sprint
        ? [marks.get(key) === "current" ? t("issues.sprints.current") : "", sprintDates(sprint, i18n.language)]
            .filter(Boolean)
            .join(" · ")
        : "",
    }));
  }, [issues, order, query, meId, marks, ranks, t, i18n.language]);
  const { list: unreadList, byTask: unread } = useUnreadByTask();
  // A screenful of rows while the list slides in, the rest once it is in (each row has a face to draw).
  const reveal = useRevealCount();
  let row = 0;
  // By sprint, a task says the stage its section no longer does.
  const colors = useContext(Colors);
  const stageOf = (i: Issue) => {
    const column = columnOfIssue(i, columns);
    return {
      label: column ? columnLabel(column) : t(`issues.status.${i.status}`),
      color: column ? colors.column(column, i.project?.id) : STAGE_COLOR[i.status],
    };
  };
  return (
    <>
      <View style={styles.search}>
        <SearchField
          value={q}
          onChangeText={setQ}
          placeholder={t("mobile.issues.search")}
          accessibilityLabel={t("mobile.issues.search")}
          returnKeyType="search"
        />
      </View>
      {/* A search leaves tasks out on purpose. */}
      {query ? null : <UnreadElsewhere unread={unreadList} shown={sections.flatMap((s) => s.items.map((i) => i.id))} />}
      {sections.length === 0 ? (
        query ? (
          <NoResults
            title={t("common.noMatch", { q: q.trim() })}
            label={t("filters.clearSearch")}
            onPress={() => setQ("")}
          />
        ) : narrowed ? (
          <NoResults icon="filter" title={t("issues.noResults")} label={t("filters.clearAll")} onPress={onAll} />
        ) : (
          <EmptyState size="inline" title={t("mobile.issues.columnEmpty")} />
        )
      ) : (
        sections.map((s) =>
          row >= reveal ? null : (
            <Fragment key={s.key}>
              <SectionHeader title={s.note ? `${s.title} · ${s.note}` : s.title} count={s.items.length} />
              {s.items.map((i, n) => {
                row += 1;
                const counts = unread.get(i.id);
                const stage = stageOf(i);
                return row > reveal ? null : (
                  <TaskRow
                    key={i.id}
                    issue={i}
                    divider={n > 0}
                    live={row <= LIVE_CARDS}
                    project={project === ""}
                    unread={counts?.unread ?? 0}
                    mentions={counts?.mentions ?? 0}
                    stage={stage.label}
                    color={stage.color}
                    says={marks !== null}
                    acts={acts}
                    picked={picked ? picked.has(i.id) : null}
                  />
                );
              })}
            </Fragment>
          ),
        )
      )}
    </>
  );
}

/**
 * A task in the list, in the app's list row: the check in the lead column in its stage's color, the title in
 * the row's own type on two lines at most (its screen says it whole), then who has it (the agent's face, moving while
 * it works) and its one state in the board card's words ("Pergunta algo" in the attention color), else its due date in
 * words. A long name wraps beside its face, and a state that doesn't fit goes under it, whole. A reply I haven't read
 * in its conversation marks it as an unread row, with the red count of mentions of me. Drawn again only when its task
 * changes: a letter typed in the search redraws none of the rows that stay.
 */
const TaskRow = memo(function TaskRow({
  issue: i,
  divider,
  live,
  project,
  stage,
  color,
  says,
  acts,
  picked,
  unread,
  mentions,
}: {
  issue: Issue;
  divider: boolean;
  live: boolean;
  /** Its column's name and color. */
  stage: string;
  color: string;
  /** The row says its stage: its section doesn't. */
  says: boolean;
  /** Its project after who has it. A project's own list leaves it out. */
  project: boolean;
  /** What holding it opens; null for who can't change tasks. */
  acts: TaskActs | null;
  /** While tasks are being picked: whether this one is. */
  picked: boolean | null;
  unread: number;
  mentions: number;
}) {
  const { t, i18n } = useTranslation();
  const press = useTaskPress(i, acts, picked);
  const c = useColors();
  const dir = useRowDirectory();
  const { state, words } = useCardState(i);
  const done = i.status === "done";
  const running = state?.kind === "running";
  const title = taskTitleText(i.title);
  const github = [
    i.githubUrl ? githubLinkLabel(i.githubUrl) : null,
    i.pullRequests.length ? t("issues.pr", { number: i.pullRequests.at(-1)?.number }) : null,
    i.githubSync ? t(githubStateKey(i.githubSync.state)) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const who =
    i.assignees.length > 0
      ? assigneeNames(
          t,
          i.assignees.map((a) => dir.nameOf(a)),
        )
      : t("mobile.issues.nobody");
  const priority = ownPriority(i)?.name ?? (i.priority === "normal" ? null : t(`issues.priority.${i.priority}`));
  const due = i.dueDate && !done ? dueLabel(t, i18n.language, i.dueDate) : null;
  const axis = mediaRowAxis(16, textLineOf("small", useFontScale(), LIST_PREVIEW));
  return (
    <ListRow
      divider={divider}
      leading={<Icon name={done ? "checkc" : "circle"} size={CHECK} color={bodyTones(color)[2] ?? c.faint} />}
      leadingSize={CHECK}
      title={title}
      titleLines={2}
      sub={
        <View style={styles.subLine}>
          <View style={styles.person}>
            {i.assignees.length > 1 ? (
              <View style={{ marginTop: axis.face }}>
                <AssigneeFace issue={i} size={20} live={live} ring={c.bg} running={running} />
              </View>
            ) : i.assignees[0] ? (
              <View style={{ marginTop: axis.face }}>
                <Face who={i.assignees[0]} size={16} live={live} mode={running ? "run" : "idle"} />
              </View>
            ) : null}
            <Text variant="small" tone="muted" style={[LIST_PREVIEW, styles.shrink, { paddingTop: axis.words }]}>
              {who}
              {github ? ` · ${github}` : ""}
              {!state && due ? ` · ${due}` : ""}
            </Text>
          </View>
          {project && i.project ? <ProjectName project={i.project} variant="small" /> : null}
          {state && words ? <StateWords state={state} words={words} /> : null}
          <TaskChips issue={i} stage={says ? { label: stage, color } : undefined} />
        </View>
      }
      {...press}
      {...(picked === null ? {} : { trailing: <PickMark on={picked} />, opens: false })}
      unread={unread > 0}
      {...(mentions > 0 ? { trailing: <MentionCount count={mentions} /> } : { dot: unread > 0 })}
      accessibilityLabel={[
        title,
        who,
        says ? stage : null,
        priority,
        i.labels.join(", "),
        github,
        project ? i.project?.name : null,
        words ?? due,
        unread > 0 ? t("shell.unread", { count: unread }) : null,
        mentions > 0 ? t("shell.unreadMentions", { count: mentions }) : null,
      ]
        .filter(Boolean)
        .join(", ")}
    />
  );
});

/**
 * Quadro, under the views: the stage chips with their counts, then the stages side by side, one column a swipe wide
 * with the next one's edge in sight. A column is as long as its cards; the page scrolls them with the title.
 */
function Board({
  issues,
  order,
  columns,
  mayNew,
  project,
}: {
  issues: Issue[];
  order: (items: Issue[]) => Issue[];
  columns: IssueColumn[];
  mayNew: boolean;
  project: string;
}) {
  const { t } = useTranslation();
  // The width the pager lays out in: the readable column on a large screen (ADR 0212), the pane's in a split; the
  // window's on a phone.
  const width = useContentWidth() - 2 * useReadableSide();
  // Read once for the board: a card that reads the whole list itself is drawn again, every card, whenever any task's
  // count changes.
  const { list: unreadList, byTask: unread } = useUnreadByTask();
  const pager = useRef<ScrollViewInstance>(null);
  const [tab, setTab] = useState(0);
  // A tab tapped: where the pager is going, so the columns it passes on the way don't light up.
  const going = useRef<number | null>(null);
  const board = useMemo(() => issueBoard(issues, columns, order), [issues, columns, order]);
  const columnWidth = width - PEEK - SCREEN_X;
  const step = columnWidth + COLUMN_GAP;
  const columnAt = (x: number) => Math.max(0, Math.min(board.length - 1, Math.round(x / step)));
  const onPagerScroll = (x: number) => {
    const at = columnAt(x);
    if (going.current === null) setTab(at);
    else if (at === going.current && Math.abs(x - at * step) < 1) going.current = null;
  };
  const go = (index: number) => {
    going.current = index === tab ? null : index;
    setTab(index);
    pager.current?.scrollTo({ x: index * step, animated: true });
  };
  return (
    <>
      <UnreadElsewhere unread={unreadList} shown={issues.map((i) => i.id)} />
      <Filters
        items={board.map((b) => ({
          key: b.stage,
          label: t(`mobile.issues.section.${b.stage}`),
          count: b.count,
        }))}
        value={board[tab]?.stage ?? ""}
        onChange={(k) => go(board.findIndex((b) => b.stage === k))}
      />
      <ScrollView
        ref={pager}
        horizontal
        showsHorizontalScrollIndicator={false}
        snapToInterval={step}
        decelerationRate="fast"
        disableIntervalMomentum
        contentContainerStyle={styles.pager}
        scrollEventThrottle={32}
        onScrollBeginDrag={() => {
          going.current = null;
        }}
        onScroll={(e) => onPagerScroll(e.nativeEvent.contentOffset.x)}
      >
        {board.map((b) => (
          <Column key={b.stage} column={b} width={columnWidth} mayNew={mayNew} project={project} unread={unread} />
        ))}
      </ScrollView>
    </>
  );
}

/** A stage's column: its cards (under its board columns' headers where the board is customized), or that it's empty. */
function Column({
  column: b,
  width,
  mayNew,
  project,
  unread,
}: {
  column: BoardColumn;
  width: number;
  mayNew: boolean;
  project: string;
  unread: ReadonlyMap<string, UnreadTask>;
}) {
  const { t } = useTranslation();
  const columnLabel = useColumnLabel();
  const { acts, picked } = useContext(Picking);
  // A task that moves to another stage while the person watches leaves this column and fades into its new one;
  // the rest slide into place. The cards there when the board loads don't each fade.
  const reduced = useReducedMotion();
  const fade = reduced ? {} : { entering: FadeIn.duration(160), exiting: FadeOut.duration(120) };
  const layout = reduced ? undefined : LinearTransition.duration(220);
  const newIn = (column: string) => () =>
    router.push({
      pathname: "/issues/new",
      params: { column, ...(project && project !== NO_PROJECT ? { project } : {}) },
    });
  let card = 0;
  return (
    <View style={[styles.column, { width }]}>
      <LayoutAnimationConfig skipEntering>
        {b.groups.length === 0 ? (
          <Animated.View {...fade}>
            <Text variant="subhead" tone="faint" style={styles.none}>
              {t("mobile.issues.columnEmpty")}
            </Text>
          </Animated.View>
        ) : null}
        {b.groups.map((g) => (
          <Fragment key={g.key}>
            {b.showColumns && g.column ? (
              <ColumnHeader
                label={columnLabel(g.column)}
                count={g.items.length}
                {...(mayNew && g.column.stage === "todo" ? { onNew: newIn(g.column.id) } : {})}
              />
            ) : null}
            {g.items.map((i) => {
              card += 1;
              const counts = unread.get(i.id);
              return (
                <Animated.View key={i.id} {...fade} layout={layout}>
                  <BoardCard
                    issue={i}
                    live={card <= LIVE_CARDS}
                    project={project === ""}
                    mentions={counts?.mentions ?? 0}
                    unread={counts?.unread ?? 0}
                    acts={acts}
                    picked={picked ? picked.has(i.id) : null}
                  />
                </Animated.View>
              );
            })}
          </Fragment>
        ))}
      </LayoutAnimationConfig>
    </View>
  );
}

const styles = StyleSheet.create({
  // The views first under the title, the project chip under them, in both views: neither moves when the view changes.
  views: { paddingHorizontal: SCREEN_X, paddingTop: 4, paddingBottom: 12, gap: 8 },
  project: { flexDirection: "row" },
  search: { paddingHorizontal: SCREEN_X, paddingBottom: 8 },
  // Who has it with the date, then the state, wrapping between them, never the face alone on a line.
  subLine: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 2, minWidth: 0 },
  person: { flexDirection: "row", alignItems: "flex-start", gap: 4, flexShrink: 1 },
  shrink: { flexShrink: 1, minWidth: 0 },
  // Edge to edge: the columns slide under the screen's sides, the first one on the title's line. Each column is as
  // long as its own cards.
  pager: {
    paddingLeft: SCREEN_X,
    paddingRight: PEEK - COLUMN_GAP,
    paddingTop: 8,
    gap: COLUMN_GAP,
    alignItems: "flex-start",
  },
  column: { borderRadius: 20, padding: 10, gap: 10 },
  none: { padding: 16, textAlign: "center" },
});
