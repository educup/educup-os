import type { NamedIssuesView } from "@agenteschat/client";
import {
  useIssuesView,
  useIssueViewAction,
  useIssueViews,
  useKeepIssueView,
  useSetIssuesView,
} from "@agenteschat/client";
import {
  discarded,
  hasViews,
  ISSUE_VIEW_NAME_MAX,
  isViewChanged,
  MY_VIEW,
  openViewId,
  viewsOf,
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
  Input,
  Locked,
  MenuItem,
  MenuRadioGroup,
  MenuSeparator,
  MoreMenu,
  Row,
  Tabs,
} from "@agenteschat/ui";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import "./issue-view-tabs.css";

/**
 * Which view of the tasks is open here (ADR 0333) and how it looks at them: the person's own unnamed one, or a named
 * one with what they changed on it. It lives in the address (`?view=`), so each one opened is a page to go back to. An
 * address that names none opens the last one opened here, one that names a view that is gone the person's own.
 */
export function useTaskView(project: string | undefined) {
  const { org } = useOrg();
  const own = useIssuesView(org.id);
  const setOwn = useSetIssuesView(org.id);
  const named = useIssueViews(org.id);
  const keep = useKeepIssueView(org.id);
  const { mutate } = useIssueViewAction(org.id);
  const navigate = useNavigate();
  const wanted = useRouterState({ select: (s) => (s.location.search as { view?: string }).view });
  const tabs = viewsOf(named.data ?? [], project);
  const openId = openViewId(tabs, wanted);
  const current = tabs.find((v) => v.id === openId) ?? null;

  // A link to a view made since the list was read: read once more before saying it isn't there.
  const missing = hasViews(project) && wanted !== undefined && wanted !== MY_VIEW && !current;
  const [asked, setAsked] = useState<string>();
  const looking = missing && !named.isError && asked !== wanted;
  const { refetch } = named;
  useEffect(() => {
    if (looking && !named.isFetching) void refetch().finally(() => setAsked(wanted));
  }, [looking, named.isFetching, refetch, wanted]);

  const settled = named.isSuccess && !looking;
  const show = (view: string | undefined, replace = false) =>
    navigate({
      to: ".",
      replace,
      search: ((prev: Record<string, unknown>) => {
        const { view: _view, ...rest } = prev;
        return view ? { ...rest, view } : rest;
      }) as never,
    });
  // The address always names the open one where there are several, so Back finds each.
  const address = tabs.length > 0 ? openId : undefined;
  useEffect(() => {
    if (settled && wanted !== address) void show(address, true);
  });
  // The last one opened here, for next time and for the person's other devices.
  const place = project ?? "";
  const told = useRef("");
  const going = useRef<string | null>(null);
  useEffect(() => {
    if (!settled || tabs.length === 0 || told.current === `${place} ${openId}`) return;
    told.current = `${place} ${openId}`;
    if (openViewId(tabs, undefined) !== openId)
      mutate({ type: "open", projectId: project || null, viewId: openId === MY_VIEW ? null : openId });
  });

  return {
    project,
    tabs,
    current,
    view: current?.mine ?? own.data ?? ISSUES_VIEW_DEFAULT,
    change: (change: IssuesViewChange | null) => (current ? keep(current.id, change) : setOwn(change)),
    /** Until it is known which view opens, and how it looks. */
    loading: own.isLoading || named.isLoading || looking,
    /** Opens a view as a page of its own; what was open on this one (a task, the value picked beside them) stays there. */
    go: async (id: string) => {
      // A tab says it was chosen twice, pressed and then focused: one page, not two to go back through.
      if (going.current === id) return;
      going.current = id;
      // Where the address named none, Back has to find the view that was open.
      if (wanted === undefined) await show(MY_VIEW, true);
      await navigate({
        to: ".",
        search: ((prev: Record<string, unknown>) => {
          const { open: _open, m: _m, slice: _slice, ...rest } = prev;
          return { ...rest, view: id };
        }) as never,
      });
      going.current = null;
    },
    /** Leaves a view about to go: not a page to come back to. */
    leave: () => show(MY_VIEW, true),
  };
}

/** Which view is open, by its id, and whether it is a board or a list: for what stands around the page. */
export function useOpenView(orgId: string) {
  const own = useIssuesView(orgId).data;
  const views = useIssueViews(orgId).data ?? [];
  const project = useRouterState({ select: (s) => (s.location.search as { project?: string }).project });
  const wanted = useRouterState({ select: (s) => (s.location.search as { view?: string }).view });
  const tabs = viewsOf(views, project);
  const id = openViewId(tabs, wanted);
  return { id, layout: (tabs.find((v) => v.id === id)?.mine ?? own)?.layout };
}

type TaskViewState = ReturnType<typeof useTaskView>;
type Naming = { type: "new" } | { type: "rename"; view: NamedIssuesView };

/**
 * The tabs over the tasks, one per view: the person's own first, then the named ones, "+" for a new one from what is on
 * screen, and the open one's ⋯. With something changed on a named view, "Save changes" and "Discard" after them.
 */
export function IssueViewTabs({ at }: { at: TaskViewState }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { tabs, current, view, project, go } = at;
  const action = useIssueViewAction(org.id);
  const posts = can(org, "post");
  const [naming, setNaming] = useState<Naming | null>(null);
  const [deleting, setDeleting] = useState<NamedIssuesView | null>(null);
  if (!hasViews(project)) return null;
  const changes = Boolean(current && (posts || current.private));
  const changed = current !== null && isViewChanged(current);
  const index = tabs.findIndex((v) => v.id === current?.id);
  const update = (patch: { move?: "left" | "right"; private?: boolean }) =>
    current && action.mutate({ type: "update", viewId: current.id, ...patch });
  const copy = (v: NamedIssuesView) =>
    action.mutate(
      {
        type: "create",
        name: t("rolesPage.copyName", { name: v.name }).slice(0, ISSUE_VIEW_NAME_MAX),
        projectId: v.projectId,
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
          items={[
            { value: MY_VIEW, label: t("issues.views.own") },
            ...tabs.map((v) => ({
              value: v.id,
              label: (
                <span className="issue-views__tab">
                  {v.private && <Icon name="lock" size={14} label={t("agentHubWeb.onlyYou")} />}
                  {v.name}
                  {isViewChanged(v) && <Icon name="edit" size={14} label={t("agentHubWeb.pendingChanges")} />}
                </span>
              ),
            })),
          ]}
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
        <MoreMenu label={t("issues.sprints.options", { name: current.name })}>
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
              {posts && (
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
              <MenuSeparator />
              <MenuItem icon="trash" danger onSelect={() => setDeleting(current)}>
                {t("routines.delete")}
              </MenuItem>
            </>
          )}
        </MoreMenu>
      )}
      {current && changed && (
        <span className="issue-views__save">
          <Button
            size="sm"
            onClick={() => action.mutate({ type: "keep", viewId: current.id, view: discarded(current) })}
          >
            {t("common.discard")}
          </Button>
          {changes && (
            <Button
              size="sm"
              variant="primary"
              onClick={() => action.mutate({ type: "update", viewId: current.id, view: current.mine })}
            >
              {t("agent.saveChanges")}
            </Button>
          )}
        </span>
      )}
      {naming && (
        <NameDialog
          view={naming.type === "rename" ? naming.view : undefined}
          shares={posts}
          onClose={() => setNaming(null)}
          onNew={(name, own) =>
            action.mutateAsync({ type: "create", name, private: own, projectId: project || null, view })
          }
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
  /** The view to rename. None: a new one. */
  view?: NamedIssuesView;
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
