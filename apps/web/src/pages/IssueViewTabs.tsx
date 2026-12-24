import type { IssueProjects, IssuesView, NamedIssuesView } from "@agenteschat/client";
import { useIssueViewAction, useIssueViews, useKeepIssueView } from "@agenteschat/client";
import { isUuid } from "@agenteschat/client/lib/format";
import { ALL_PROJECTS, projectFilterOf } from "@agenteschat/client/lib/issue-projects";
import {
  discarded,
  ISSUE_VIEW_NAME_MAX,
  isViewChanged,
  MY_VIEW,
  openViewId,
  projectShown,
  tasksOpenOn,
} from "@agenteschat/client/lib/issue-views";
import { ISSUES_VIEW_DEFAULT, type IssuesViewChange } from "@agenteschat/client/lib/issues-view";
import { can } from "@agenteschat/client/lib/permissions";
import {
  Button,
  CheckboxPill,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Icon,
  type IconName,
  Input,
  Locked,
  MenuItem,
  MenuRadioGroup,
  MenuSeparator,
  MoreMenu,
  Row,
  Tabs,
  useMatchMedia,
} from "@agenteschat/ui";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import "./issue-view-tabs.css";

/** On an entry of the history whose project the person chose there: Back to one is that choice again. */
const PICKED = "projectPicked";
const pickedProject = (s: { location: { state: object } }) => PICKED in s.location.state;

/**
 * Which view of the tasks is open (ADR 0333), over which project and how it looks at them: the person's own, or a named
 * one, with what they changed on it. The address says both (`?view=`, `?project=`), so each one is a page to go back to,
 * to reload and to send. Its project wins on screen: a link shows the one it names, and is a change to the view only
 * once the person chooses. An address with none has the view's own put in it, and one that names no view opens the last
 * one opened (`openViewId`), one that names a view that is gone the person's own.
 */
export function useTaskView(projects: { data?: IssueProjects; isFetching: boolean }) {
  const { org } = useOrg();
  const named = useIssueViews(org.id);
  const keep = useKeepIssueView(org.id);
  const { mutate } = useIssueViewAction(org.id);
  const navigate = useNavigate();
  const wanted = useRouterState({ select: (s) => (s.location.search as { view?: string }).view });
  const written = useRouterState({ select: (s) => (s.location.search as { project?: string }).project });
  // Anything that isn't a project's id says nothing, and leaves the address.
  const asked = projectFilterOf(written);
  const picked = useRouterState({ select: pickedProject });
  // A view over a project deleted since is over every task, as the server has it by now.
  const isGone = (project: string | undefined) =>
    project !== undefined &&
    isUuid(project) &&
    projects.data !== undefined &&
    !projects.data.projects.some((p) => p.id === project);
  const live = (view: IssuesView) => (isGone(view.project) ? { ...view, project: "" } : view);
  const list = (named.data ?? NO_TABS).map((v) => ({ ...v, view: live(v.view), mine: live(v.mine) }));
  const openId = openViewId(list, wanted, asked);
  const open = list.find((v) => v.id === openId);

  // A link to a view made since the list was read: read once more before saying it isn't there.
  const missing = wanted !== undefined && !list.some((v) => v.id === wanted);
  const [again, setAgain] = useState<string>();
  const looking = missing && !named.isError && again !== wanted;
  const { refetch } = named;
  useEffect(() => {
    if (looking && !named.isFetching) void refetch().finally(() => setAgain(wanted));
  }, [looking, named.isFetching, refetch, wanted]);
  const settled = named.isSuccess && !looking;

  const kept = open?.mine.project ?? "";
  const gone = written !== asked || (isGone(asked) && !projects.isFetching);
  const project = projectShown(asked, kept);

  const show = (view: string | undefined, next: string | undefined, replace = true) =>
    navigate({
      to: ".",
      replace,
      search: ((prev: Record<string, unknown>) => {
        const { view: _view, project: _project, ...rest } = prev;
        return { ...rest, ...(view ? { view } : {}), ...(next ? { project: next } : {}) };
      }) as never,
    });
  // The address names the view where there are several.
  const address = list.length > 1 ? openId : undefined;
  /** The view and its project, when the address last said what it keeps. */
  const agreed = useRef<{ view: string; project: string } | null>(null);
  const keeping = useRef("");
  useEffect(() => {
    if (!settled || !open) return;
    if (agreed.current?.view !== openId) agreed.current = null;
    const was = agreed.current?.project;
    if (project === kept) {
      agreed.current = { view: openId, project };
      keeping.current = "";
    }
    // Changed under the address (discarded, saved by someone else, on another device): the address follows.
    const follows = project !== kept && project === was;
    if (gone || follows) void show(address, kept);
    else if (asked === undefined ? kept : asked === ALL_PROJECTS && !kept && !picked) void show(address, kept);
    else if (wanted !== address) void show(address, asked);
    else if (picked && project !== kept && keeping.current !== `${openId} ${project}`) {
      keeping.current = `${openId} ${project}`;
      keep(openId, { project });
    }
  });
  // The last one opened, for next time and for the person's other devices.
  const told = useRef("");
  const going = useRef<string | null>(null);
  useEffect(() => {
    if (!settled || !open || list.length < 2 || told.current === openId) return;
    told.current = openId;
    if (!open.last) mutate({ type: "open", view: open });
  });

  const view = open ? { ...open.mine, project } : ISSUES_VIEW_DEFAULT;
  const current = open && { ...open, mine: view };
  return {
    project,
    tabs: list.map((v) => (current && v.id === openId ? current : v)),
    current,
    view,
    change: (change: IssuesViewChange | null) => keep(openId, change),
    /** Chooses a project ("" for every task): a change to the view, and a page of its own to go back from. */
    choose: async (next: string) => {
      if (next === project) return;
      const page = (chosen: string, replace: boolean) =>
        navigate({
          to: ".",
          replace,
          state: { [PICKED]: true } as never,
          search: ((prev: Record<string, unknown>) => {
            const { open: _open, m: _m, ...rest } = prev;
            return { ...rest, project: chosen || ALL_PROJECTS };
          }) as never,
        });
      // Back has to find the one that was on screen.
      if (!picked) await page(project, true);
      await page(next, false);
    },
    save: () => mutate({ type: "update", viewId: openId, view }),
    /** The address first: its project would stand as a change to what was discarded. */
    discard: async () => {
      if (!current) return;
      await show(address, current.view.project || ALL_PROJECTS);
      mutate({ type: "keep", viewId: openId, view: discarded(current) });
    },
    /** Until it is known which view opens, and how it looks. */
    loading: named.isLoading || looking,
    /** Opens a view as a page of its own; what was open on this one (a task, the value picked beside them, a link's own filter) stays there. */
    go: async (id: string) => {
      // A tab says it was chosen twice, pressed and then focused: one page, not two to go back through.
      if (going.current === id) return;
      going.current = id;
      // Where the address named none, Back has to find the view that was open.
      if (wanted === undefined) await show(openId, asked);
      await navigate({
        to: ".",
        search: ((prev: Record<string, unknown>) => {
          const { open: _o, m: _m, slice: _s, project: _p, scope: _scope, due: _due, ...rest } = prev;
          return { ...rest, view: id };
        }) as never,
      });
      going.current = null;
    },
    /** Leaves a view about to go: not a page to come back to. */
    leave: () => show(MY_VIEW, undefined),
  };
}
const NO_TABS: NamedIssuesView[] = [];

/** Which view is open, by its id, over which project, and whether it is a board or a list: for what stands around the page. */
export function useOpenView(orgId: string) {
  const views = useIssueViews(orgId).data ?? NO_TABS;
  const project = projectFilterOf(
    useRouterState({ select: (s) => (s.location.search as { project?: string }).project }),
  );
  const view = useRouterState({ select: (s) => (s.location.search as { view?: string }).view });
  const opens = tasksOpenOn(views, { view, project });
  return { ...opens, layout: views.find((v) => v.id === opens.id)?.mine.layout };
}

type TaskViewState = ReturnType<typeof useTaskView>;
const NARROW = "(max-width: 1199px)";
type Naming = { type: "new" } | { type: "rename"; view: NamedIssuesView };

/**
 * The tabs over the tasks, one per view, the same ones over any project: the person's own where they put it among the
 * named ones, "+" for a new one from what is on screen, and the open one's ⋯. With something changed on it, "Save
 * changes" and "Discard" after them. The person's own is never deleted nor shared: there is always one to open.
 */
export function IssueViewTabs({ at }: { at: TaskViewState }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { tabs, current, view, go } = at;
  const action = useIssueViewAction(org.id);
  const posts = can(org, "post");
  const [naming, setNaming] = useState<Naming | null>(null);
  const [deleting, setDeleting] = useState<NamedIssuesView | null>(null);
  const nameOf = (v: NamedIssuesView) => v.name || t("issues.views.own");
  const own = current?.id === MY_VIEW;
  const changes = Boolean(current && (posts || current.private));
  const changed = current !== undefined && isViewChanged(current);
  const index = tabs.findIndex((v) => v.id === current?.id);
  // In the tabs' row whatever its width, so a change moves nothing under it: as icons where words don't fit.
  const narrow = useMatchMedia(NARROW);
  const word = (icon: IconName, label: string) =>
    narrow ? { icon, iconOnly: true, "aria-label": label, title: label } : { children: label };
  const update = (patch: { move?: "left" | "right"; private?: boolean }) =>
    current && action.mutate({ type: "update", viewId: current.id, ...patch });
  const copy = (v: NamedIssuesView) =>
    action.mutate(
      {
        type: "create",
        name: t("rolesPage.copyName", { name: nameOf(v) }).slice(0, ISSUE_VIEW_NAME_MAX),
        private: v.private || !posts,
        view: v.view,
      },
      { onSuccess: (made) => made && void go(made.id) },
    );
  return (
    <div className="issue-views">
      <div className="issue-views__strip">
        <Tabs
          label={t("issues.display.title")}
          value={current?.id ?? MY_VIEW}
          onValueChange={(id) => void go(id)}
          items={tabs.map((v) => ({
            value: v.id,
            label: (
              <span className="issue-views__tab">
                {v.private && v.id !== MY_VIEW && <Icon name="lock" size={14} label={t("agentHubWeb.onlyYou")} />}
                {nameOf(v)}
                {isViewChanged(v) && <Icon name="edit" size={14} label={t("agentHubWeb.pendingChanges")} />}
              </span>
            ),
          }))}
        >
          {null}
        </Tabs>
      </div>
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        icon="plus"
        aria-label={t("issues.views.new")}
        title={t("issues.views.new")}
        onClick={() => setNaming({ type: "new" })}
      />
      {current && (
        <MoreMenu label={t("issues.sprints.options", { name: nameOf(current) })}>
          {changes && (
            <MenuItem icon="edit" onSelect={() => setNaming({ type: "rename", view: current })}>
              {t("issues.columns.rename")}
            </MenuItem>
          )}
          <MenuItem icon="copy" disabled={action.isPending} onSelect={() => copy(current)}>
            {t("rolesPage.duplicate")}
          </MenuItem>
          {changes && (
            <>
              <MenuItem icon="chevronLeft" disabled={index === 0} onSelect={() => update({ move: "left" })}>
                {t("issues.columns.moveLeft")}
              </MenuItem>
              <MenuItem
                icon="chevronRight"
                disabled={index === tabs.length - 1}
                onSelect={() => update({ move: "right" })}
              >
                {t("issues.columns.moveRight")}
              </MenuItem>
              {posts && !own && (
                <>
                  <MenuSeparator />
                  <MenuRadioGroup
                    label={t("vault.access.peopleTitle")}
                    value={current.private ? "me" : "everyone"}
                    onValueChange={(who) => update({ private: who === "me" })}
                    options={[
                      { value: "everyone", label: t("rolesPage.everyoneName") },
                      { value: "me", label: t("agentHubWeb.onlyYou") },
                    ]}
                  />
                </>
              )}
              {!own && (
                <>
                  <MenuSeparator />
                  <MenuItem icon="trash" danger onSelect={() => setDeleting(current)}>
                    {t("routines.delete")}
                  </MenuItem>
                </>
              )}
            </>
          )}
        </MoreMenu>
      )}
      {current && changed && (
        <span className="issue-views__save">
          <Button size="sm" {...word("undo", t("common.discard"))} onClick={() => void at.discard()} />
          {changes && (
            <Button size="sm" variant="primary" {...word("check", t("agent.saveChanges"))} onClick={at.save} />
          )}
        </span>
      )}
      {naming && (
        <NameDialog
          view={naming.type === "rename" ? { id: naming.view.id, name: nameOf(naming.view) } : undefined}
          shares={posts}
          onClose={() => setNaming(null)}
          onNew={(name, own) => action.mutateAsync({ type: "create", name, private: own, view })}
          onDone={(made) => void go(made.id)}
        />
      )}
      {deleting && (
        <Dialog
          open
          onOpenChange={(open) => !open && setDeleting(null)}
          title={t("rolesPage.deleteTitle", { name: deleting.name })}
          description={t("common.cantUndo")}
          closeLabel={t("common.close")}
          size="sm"
        >
          <DialogFooter>
            <Button onClick={() => setDeleting(null)}>{t("common.cancel")}</Button>
            <Button
              variant="danger"
              onClick={() => {
                setDeleting(null);
                void at.leave().then(() => action.mutate({ type: "delete", viewId: deleting.id }));
              }}
            >
              {t("routines.delete")}
            </Button>
          </DialogFooter>
        </Dialog>
      )}
    </div>
  );
}

/** A new view's name and whose it is, or another name for one. Mounted while open. */
function NameDialog({
  view,
  shares,
  onClose,
  onNew,
  onDone,
}: {
  /** The view to rename, by the name on its tab. None: a new one. */
  view?: Pick<NamedIssuesView, "id" | "name">;
  /** May make one for everyone. */
  shares: boolean;
  onClose: () => void;
  onNew: (name: string, own: boolean) => Promise<NamedIssuesView | undefined>;
  onDone: (made: NamedIssuesView) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const action = useIssueViewAction(org.id);
  const [name, setName] = useState(view?.name ?? "");
  const [own, setOwn] = useState(!shares);
  const [pending, setPending] = useState(false);
  const save = async () => {
    const value = name.trim();
    if (!value || pending) return;
    if (view) {
      if (value !== view.name) action.mutate({ type: "update", viewId: view.id, name: value });
      return onClose();
    }
    setPending(true);
    // A refusal is said by the app's own notice, and what was typed stays.
    const made = await onNew(value, own).catch(() => undefined);
    setPending(false);
    if (!made) return;
    onClose();
    onDone(made);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !pending && onClose()}
      title={t(view ? "issues.columns.rename" : "issues.views.new")}
      closeLabel={t("common.close")}
      size="sm"
    >
      <form
        style={{ display: "contents" }}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Locked when={pending}>
          <DialogBody>
            <Field label={t("rolesPage.name")} id="issue-view-name">
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={ISSUE_VIEW_NAME_MAX}
                autoComplete="off"
                autoFocus
              />
            </Field>
            {!view && (
              <Row>
                <CheckboxPill id="issue-view-own" checked={own} disabled={!shares} onCheckedChange={setOwn}>
                  {t("agentHubWeb.onlyYou")}
                </CheckboxPill>
              </Row>
            )}
          </DialogBody>
        </Locked>
        <DialogFooter>
          <Button type="button" onClick={onClose} disabled={pending}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={!name.trim()} loading={pending}>
            {t("common.save")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
