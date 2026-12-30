import type { IssueProject, IssueProjectRef, IssueProjects } from "@agenteschat/client";
import {
  type ProjectStart,
  projectPaths,
  useIssueProjectAction,
  useIssueProjects,
  useProjectSetup,
  useProjectTitles,
  useTaskAgents,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import {
  NO_PROJECT,
  PROJECT_COLORS,
  PROJECT_NAME_MAX,
  pickableProjects,
  projectFilterRows,
} from "@agenteschat/client/lib/issue-projects";
import { can } from "@agenteschat/client/lib/permissions";
import {
  Button,
  Checkbox,
  ColorDot,
  Dialog,
  DialogBody,
  DialogFooter,
  Disclosure,
  ditherUrl,
  Field,
  FilterChip,
  type FilterOption,
  Input,
  Locked,
  OptionList,
  Row,
  Select,
  Stack,
  Textarea,
} from "@agenteschat/ui";
import { useCallback, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFilterCopy } from "@/components/filters";
import { useOrg } from "@/components/org-context";
import { PrivateIssue } from "./PrivateIssue";
import { TaskAgents, UnsavedNote } from "./TaskAgents";
import "@/components/roles/roles.css";

/** The first color no project wears yet, so a new one stands apart without a choice. */
const freeColor = (projects: IssueProjectRef[]) =>
  PROJECT_COLORS.find((c) => !projects.some((p) => p.color === c)) ?? PROJECT_COLORS[0] ?? "graphite";

/**
 * "Novo projeto" and "Editar projeto": a name and one of the roles' colors. Mounted while open. `onDone` gets the
 * project as saved, so whoever opened it from a task's field can put the task in it.
 */
export function ProjectDialog({
  project,
  onClose,
  onDone,
}: {
  /** The project to edit. None: a new one. */
  project?: IssueProjectRef;
  onClose: () => void;
  onDone?: (project: IssueProjectRef) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const manager = can(org, "manage_connectors") && can(org, "post");
  const pathId = useId();
  const setup = useProjectSetup(org.id, manager);
  const savedProject = setup.local;
  const finish = () => {
    if (savedProject) onDone?.(savedProject);
    onClose();
  };
  const action = useIssueProjectAction(org.id);
  const projects = useIssueProjects(org.id).data?.projects ?? [];
  // Agent permissions chosen and not saved: they have a Save of their own, so this dialog's doesn't close over them.
  const [unsaved, setUnsaved] = useState(false);
  const [name, setName] = useState(project?.name ?? "");
  const [picked, setPicked] = useState<string | null>(project?.color ?? null);
  if (savedProject)
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && setup.stage !== "saving") finish();
        }}
        title={savedProject.name}
        closeLabel={t("common.close")}
      >
        <DialogBody>
          {setup.stage === "configure" && manager ? (
            <ProjectTitles
              orgId={org.id}
              projectId={savedProject.id}
              initial={setup.initial}
              intro={t("githubApp.setup.configure")}
              expanded
              onUnsaved={setUnsaved}
            />
          ) : (
            <p role="status" className="project-flow__note">
              {t(
                `githubApp.setup.${setup.stage === "private" ? "publishFailed" : setup.stage === "setup" ? "saving" : setup.stage}`,
              )}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          {["failed", "check", "private"].includes(setup.stage) && (
            <Button onClick={setup.fallback}>{t("githubApp.setup.connect")}</Button>
          )}
          {["failed", "private"].includes(setup.stage) && (
            <Button onClick={() => void setup.begin(savedProject)}>{t("common.retry")}</Button>
          )}
          <Button onClick={finish} disabled={setup.stage === "saving" || unsaved}>
            {t("githubApp.setup.finish")}
          </Button>
        </DialogFooter>
      </Dialog>
    );
  const color = picked ?? freeColor(projects);
  const save = () => {
    const value = name.trim();
    if (!value || action.isPending || !setup.allowed || unsaved) return;
    if (project && value === project.name && color === project.color) return onClose();
    action.mutate(
      project ? { type: "update", projectId: project.id, name: value, color } : { type: "create", name: value, color },
      {
        onSuccess: (saved) => {
          if (saved && !project && setup.path !== "empty") return void setup.begin(saved);
          if (saved) onDone?.(saved);
          onClose();
        },
      },
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t(project ? "issues.projects.edit" : "issues.projects.new")}
      closeLabel={t("common.close")}
      size="sm"
    >
      <form
        style={{ display: "contents" }}
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <Locked when={action.isPending}>
          <DialogBody>
            {!project && manager && (
              <OptionList
                aria-label={t("issues.projects.new")}
                value={setup.path}
                onValueChange={setup.choose}
                attached
                options={projectPaths.map((path) => ({
                  value: path,
                  title: t(`githubApp.setup.${path}`),
                  description: t(`githubApp.setup.${path}Hint`),
                  children:
                    path === "empty" ? undefined : setup.unavailable ? (
                      <p className="project-flow__note">{t("githubApp.setup.unavailable")}</p>
                    ) : path === "create" ? (
                      <Stack gap="form">
                        <Field label={t("githubApp.pickOrg")} id={pathId + "org"}>
                          <Select
                            value={setup.installation || undefined}
                            placeholder={t("missions.decision.pick")}
                            onValueChange={setup.install}
                            options={setup.organizations.map((i) => ({
                              value: String(i.installationId),
                              label: i.accountLogin,
                            }))}
                          />
                        </Field>
                        <Field label={t("githubApp.setup.visibility")} id={pathId + "visibility"}>
                          <Select
                            value={setup.visibility}
                            onValueChange={setup.publish}
                            options={(["private", "public"] as const).map((v) => ({
                              value: v,
                              label: t(`githubApp.setup.${v}`),
                            }))}
                          />
                        </Field>
                      </Stack>
                    ) : undefined,
                }))}
              />
            )}
            <Field label={t("rolesPage.name")} id="issue-project-name">
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={PROJECT_NAME_MAX}
                autoComplete="off"
                autoFocus
              />
            </Field>
            <span className="project-flow__label" aria-hidden="true">
              {t("rolesPage.color")}
            </span>
            <div className="roles-colors" role="radiogroup" aria-label={t("rolesPage.color")}>
              {PROJECT_COLORS.map((c) => (
                // biome-ignore lint/a11y/useSemanticElements: a swatch button in a radio group
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={color === c}
                  aria-label={t("rolesPage.colorOf", { color: c })}
                  className="roles-color"
                  style={{ backgroundImage: `url("${ditherUrl(c, 8)}")` }}
                  onClick={() => setPicked(c)}
                />
              ))}
            </div>
            {project && can(org, "manage_connectors") && (
              <ProjectTitles key={project.id} orgId={org.id} projectId={project.id} onUnsaved={setUnsaved} />
            )}
          </DialogBody>
        </Locked>
        <DialogFooter>
          <Button type="button" onClick={onClose} disabled={action.isPending}>
            {t("common.cancel")}
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={!name.trim() || action.isPending || !setup.allowed || unsaved}
            loading={action.isPending}
          >
            {project
              ? t("common.save")
              : setup.path === "create"
                ? t("githubApp.setup.create")
                : setup.path === "connect"
                  ? t("githubApp.setup.next")
                  : t("issues.projects.create")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

/** "Excluir o projeto X?": its tasks stay, with no project. Mounted while open. */
export function DeleteProjectDialog({
  project,
  onClose,
  onDeleted,
}: {
  project: IssueProjectRef;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const action = useIssueProjectAction(org.id);
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !action.isPending && onClose()}
      title={t("issues.projects.deleteTitle", { name: project.name })}
      description={t("issues.projects.deleteBody")}
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogFooter>
        <Button type="button" onClick={onClose} disabled={action.isPending}>
          {t("common.cancel")}
        </Button>
        <Button
          variant="danger"
          loading={action.isPending}
          disabled={action.isPending}
          onClick={() =>
            action.mutate(
              { type: "delete", projectId: project.id },
              {
                onSuccess: () => {
                  onDeleted();
                  onClose();
                },
              },
            )
          }
        >
          {t("issues.projects.delete")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/**
 * The toolbar's "Projeto" chip, which is the whole projects list: each project with its color and its open tasks,
 * "Sem projeto", the archived ones under their own heading, and "Novo projeto" for who may create one. Picking one
 * opens its board. With one picked the chip wears its dot and name, and × goes back to every task.
 */
export function ProjectChip({
  data,
  value,
  onChange,
  onNew,
}: {
  data: IssueProjects | undefined;
  /** A project's id, `none`, or nothing. */
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  /** Who may create tasks: "Novo projeto" at the menu's end. */
  onNew?: () => void;
}) {
  const { t } = useTranslation();
  const copy = useFilterCopy();
  const projects = data?.projects ?? [];
  const row = (p: IssueProject | null): FilterOption =>
    p
      ? {
          value: p.id,
          label: p.name,
          leading: <ColorDot color={p.color} />,
          count: p.open,
          ...(p.archived ? { group: t("issues.projects.archived") } : {}),
        }
      : { value: NO_PROJECT, label: t("issues.projects.none"), leading: <ColorDot />, count: data?.unfiled ?? 0 };
  // Before the first project there is nothing to filter by: the menu is "Novo projeto" alone, and who can't make one
  // has no chip.
  if (projects.length === 0 && !onNew) return null;
  const options = projects.length === 0 ? [] : projectFilterRows(projects).map(row);
  return (
    <FilterChip
      className="issues-project-filter"
      label={t("issues.projects.label")}
      icon="layers"
      options={options}
      value={value ? [value] : []}
      onChange={(next) => onChange(next[0])}
      valueText={(o) => o.label}
      valueLeading
      clearLabel={copy.clearOf(t("issues.projects.label"))}
      searchLabel={t("issues.projects.label")}
      action={onNew && { label: t("issues.projects.new"), icon: "plus", onSelect: onNew }}
    />
  );
}

/** In a task's project select: opens "Novo projeto" instead of choosing. */
export const NEW_PROJECT = "new";

/** What a task's "Projeto" select offers: the projects in use (and the task's own, even archived), none, a new one. */
export function useProjectOptions(current: IssueProjectRef | null | undefined, mayCreate: boolean) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const projects = useIssueProjects(org.id).data?.projects ?? (current ? [{ ...current, open: 0 }] : []);
  return [
    ...pickableProjects(projects, current).map((p) => ({
      value: p.id,
      label: p.name,
      leading: <ColorDot color={p.color} />,
    })),
    { value: NO_PROJECT, label: t("issues.projects.none"), leading: <ColorDot /> },
    ...(mayCreate ? [{ value: NEW_PROJECT, label: t("issues.projects.new"), action: true }] : []),
  ];
}

/** The groups whose choices are places to go (a board to open), drawn as a list rather than as toggles. */
const LIST_GROUPS = new Set(["pickProject", "privateLive", "privateReadOnly"]);
const MODE_HINT = {
  once: "githubApp.syncTitles.onceHint",
  inbound: "githubApp.syncTitles.inboundHint",
  "two-way": "githubApp.syncTitles.twoWayHint",
} as const;
/** Past this many boards, a filter helps more than it costs. */
const FILTER_FROM = 6;

type SyncFlow = ReturnType<typeof useProjectTitles>;
type SyncGroup = SyncFlow["groups"][number];

/**
 * "GitHub Projects" in a project's dialog: a fold in "Edit project" (its GitHub reads start only once it opens), the
 * whole step after "Save and connect".
 */
export function ProjectTitles({
  orgId,
  projectId,
  initial,
  intro,
  expanded,
  onUnsaved,
}: {
  orgId: string;
  projectId: string;
  initial?: ProjectStart;
  /** The line that leads the step after "Save and connect", until the project is connected. */
  intro?: string;
  expanded?: boolean;
  /** Agent permissions chosen here and not saved yet. */
  onUnsaved?: (unsaved: boolean) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(!!expanded);
  // Folded over agent permissions not saved yet, it stays there with them, and says so.
  const [held, setHeld] = useState(false);
  const hold = useCallback(
    (unsaved: boolean) => {
      setHeld(unsaved);
      onUnsaved?.(unsaved);
    },
    [onUnsaved],
  );
  if (expanded)
    return <ProjectSync orgId={orgId} projectId={projectId} initial={initial} intro={intro} onUnsaved={onUnsaved} />;
  return (
    <>
      <Disclosure open={open} onOpenChange={setOpen} summary={t("githubApp.syncTitles.heading")}>
        {(open || held) && <ProjectSync orgId={orgId} projectId={projectId} initial={initial} onUnsaved={hold} />}
      </Disclosure>
      {!open && held && <UnsavedNote />}
    </>
  );
}

/** One step: its heading, then its choices as toggles, a list of places, one checkbox, or a line when it has none. */
function SyncStep({ g, busy }: { g: SyncGroup; busy: boolean }) {
  const checkId = useId();
  const only = g.options.length === 1 ? g.options[0] : undefined;
  // The step that writes: the flow's one primary action, at its end, with what it will bring.
  if (g.section === "confirm" && only)
    return (
      <Row gap={3} wrap align="center" justify="end">
        <span className="project-flow__note">{g.label}</span>
        <Button type="button" variant="primary" wrap disabled={busy} onClick={only.pick}>
          {only.label}
        </Button>
      </Row>
    );
  if (!g.options.length)
    return (
      <p className="project-flow__note" role={g.key === "grantsMissing" ? "alert" : undefined}>
        {g.label}
      </p>
    );
  if (only && only.checked !== undefined)
    return (
      <Stack gap={1}>
        <span className="project-flow__label">{g.label}</span>
        <label htmlFor={checkId} className="project-flow__check">
          <Checkbox id={checkId} checked={only.checked} disabled={busy} onCheckedChange={only.pick} />
          {only.label}
        </label>
      </Stack>
    );
  const list = LIST_GROUPS.has(g.key);
  // A lone action names itself: no heading over it.
  if (only && !list)
    return (
      <Row>
        <Button type="button" size="sm" variant="ghost" wrap disabled={busy} onClick={only.pick}>
          {only.label}
        </Button>
      </Row>
    );
  const chosen = g.options.filter((o) => o.checked);
  // One of a few, one already on: a radio list. Any number: checkboxes. Else (a choice that clears when picked again,
  // or actions): buttons, the chosen one filled.
  const single = !g.multi && !list && chosen.length === 1 && g.options.every((o) => o.checked !== undefined);
  return (
    <Stack gap={2} role="group" aria-labelledby={checkId}>
      <span className="project-flow__label" id={checkId}>
        {g.label}
      </span>
      {single ? (
        <OptionList
          layout="list"
          aria-labelledby={checkId}
          value={chosen[0]?.id ?? ""}
          onValueChange={(id) => g.options.find((o) => o.id === id && !o.checked)?.pick()}
          disabled={busy}
          options={g.options.map((o) => ({ value: o.id, title: o.label }))}
        />
      ) : g.multi ? (
        <div className="project-flow__checks">
          {g.options.map((o) => (
            <label key={o.id} htmlFor={checkId + o.id} className="project-flow__check">
              <Checkbox id={checkId + o.id} checked={!!o.checked} disabled={busy} onCheckedChange={o.pick} />
              {o.label}
            </label>
          ))}
        </div>
      ) : list ? (
        <Stack gap={1}>
          {g.options.map((o) => (
            <Button
              key={o.id}
              wrap
              block
              type="button"
              variant="ghost"
              icon="chevronRight"
              className="project-flow__place"
              disabled={busy}
              onClick={o.pick}
            >
              {o.label}
            </Button>
          ))}
        </Stack>
      ) : (
        <Row gap={2} wrap>
          {g.options.map((o) => (
            <Button
              key={o.id}
              wrap
              type="button"
              size="sm"
              variant={o.checked ? "primary" : "default"}
              icon={o.checked ? "check" : undefined}
              aria-pressed={o.checked}
              disabled={busy}
              onClick={o.pick}
            >
              {o.label}
            </Button>
          ))}
        </Row>
      )}
      {g.editor && (
        <Textarea
          aria-label={g.editor.label}
          value={g.editor.value}
          onChange={(event) => g.editor?.change(event.target.value)}
          disabled={busy}
          rows={7}
          maxLength={50_000}
        />
      )}
    </Stack>
  );
}

function ProjectSync({
  orgId,
  projectId,
  initial,
  intro,
  onUnsaved,
}: {
  orgId: string;
  projectId: string;
  initial?: ProjectStart;
  intro?: string;
  onUnsaved?: (unsaved: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const sync = useProjectTitles(orgId, projectId, (key) => t(key as "githubApp.pickTask"), initial);
  const agents = useTaskAgents(orgId, projectId, sync.teamState);
  const unsaved = !!agents?.unsaved;
  useEffect(() => {
    onUnsaved?.(unsaved);
    return () => onUnsaved?.(false);
  }, [onUnsaved, unsaved]);
  const a = sync.privateActions;
  const prefix = useId();
  const steps = (section: SyncGroup["section"]) =>
    sync.groups.filter((g) => g.section === section).map((g) => <SyncStep key={g.id} g={g} busy={sync.busy} />);
  const count = (pick: (g: SyncGroup) => boolean) => sync.groups.filter(pick).reduce((n, g) => n + g.options.length, 0);
  const places = count((g) => LIST_GROUPS.has(g.key));
  const repos = count((g) => g.section === "repos");
  const mapping = sync.groups.filter((g) => g.section === "mapping");
  // One filter, over the long list on screen: the boards to pick from, then the repositories of the one picked.
  const filter = (shown: number) =>
    sync.searchable &&
    (shown > FILTER_FROM || !!sync.filter) && (
      <Field id={prefix + "-filter"} label={t("githubApp.findProject")}>
        <Input value={sync.filter} onChange={(e) => sync.search(e.target.value)} />
      </Field>
    );
  return (
    <Stack gap={6} className="project-flow">
      {!sync.connected && (
        <Stack gap={2}>
          {intro && (
            <p role="status" className="project-flow__note">
              {intro}
            </p>
          )}
          <p className="project-flow__note">{t("githubApp.syncTitles.hint")}</p>
        </Stack>
      )}
      <Stack gap={4}>
        {sync.chosen && (
          <Stack gap={1}>
            <span className="project-flow__label">{t("githubApp.chosenProject")}</span>
            <span className="project-flow__chosen">{sync.chosen}</span>
          </Stack>
        )}
        {!sync.chosen && filter(places)}
        {steps("source")}
        {sync.loading && (
          <p role="status" className="project-flow__note">
            {t("common.loading")}
          </p>
        )}
      </Stack>
      {steps("manage")}
      {agents && <TaskAgents orgId={orgId} editor={agents} />}
      {repos > 0 && (
        <Stack gap={4}>
          {filter(repos)}
          {steps("repos")}
        </Stack>
      )}
      {sync.scopeControls && (
        <Stack gap={3}>
          <span className="project-flow__label" id={prefix + "-range"}>
            {t("githubApp.range.heading")}
          </span>
          <OptionList
            layout="list"
            aria-labelledby={prefix + "-range"}
            value={sync.scopeControls.options.find((o) => o.checked)?.value ?? "active"}
            onValueChange={(value) => sync.scopeControls?.options.find((o) => o.value === value)?.pick()}
            disabled={sync.busy}
            options={sync.scopeControls.options.map((o) => ({ value: o.value, title: o.label }))}
          />
          {sync.scopeControls.inputs.map((f) => (
            <Field key={f.field} id={prefix + f.field} label={f.label}>
              <Input
                type={f.field === "since" ? "date" : undefined}
                value={f.value}
                disabled={sync.busy}
                onChange={(e) => f.change(e.target.value)}
              />
            </Field>
          ))}
          <Row gap={3} wrap align="center">
            <Button
              type="button"
              size="sm"
              icon="refresh"
              loading={sync.scopeControls.counting}
              disabled={sync.busy || !sync.scopeControls.enabled}
              onClick={sync.scopeControls.preview}
            >
              {t("githubApp.range.preview")}
            </Button>
            <span role="status" className="project-flow__note">
              {sync.scopeControls.summary ?? t("githubApp.range.hint")}
            </span>
          </Row>
        </Stack>
      )}
      {sync.picking && !sync.privateMode && (
        <Stack gap={3}>
          <span className="project-flow__label" id={prefix + "-mode"}>
            {t("githubApp.syncTitles.modeHeading")}
          </span>
          <OptionList
            layout="list"
            aria-labelledby={prefix + "-mode"}
            value={sync.mode}
            onValueChange={sync.choose}
            disabled={sync.busy}
            options={(["once", "inbound", "two-way"] as const).map((m) => ({
              value: m,
              title: t(`githubApp.syncTitles.${m}`),
              description: t(MODE_HINT[m]),
            }))}
          />
        </Stack>
      )}
      {steps("access")}
      {mapping.length > 0 && (
        <Disclosure summary={t("githubApp.mappingHeading")}>
          <Stack gap={4}>
            {mapping.map((g) => (
              <SyncStep key={g.id} g={g} busy={sync.busy} />
            ))}
          </Stack>
        </Disclosure>
      )}
      {steps("confirm")}
      {sync.writeFailed && <p role="alert">{t("githubApp.privateTitleFailed")}</p>}
      {a.outcome !== undefined && (
        <p role={a.outcome ? "status" : "alert"}>
          {t(a.outcome ? "githubApp.privateDone" : "githubApp.privateFailed")}
        </p>
      )}
      {a.canCreate &&
        !sync.editor &&
        !a.itemId &&
        (a.active ? (
          <PrivateIssue actions={a} />
        ) : (
          <Row>
            <Button type="button" icon="plus" onClick={() => a.open()}>
              {t("githubApp.private_create")}
            </Button>
          </Row>
        ))}
      {sync.liveItems.length > 0 && (
        <Disclosure
          defaultOpen={!sync.choosingPrivate}
          summary={`${t("githubApp.boardIssues")} · ${sync.liveItems.length}`}
        >
          <Stack gap={3}>
            {sync.liveItems.map((item) => (
              <Stack key={item.id} gap={2} className="project-flow__item">
                <span>
                  <a href={item.url} target="_blank" rel="noopener noreferrer">
                    {item.title}
                  </a>
                  <span className="project-flow__note">
                    {" · "}
                    {[item.repository, item.status].filter(Boolean).join(" · ")}
                  </span>
                </span>
                {a.itemId === item.id && <PrivateIssue actions={a} />}
                {sync.editor?.id === item.id &&
                  (sync.editor.review ? (
                    <p>{t("githubApp.confirmPrivateTitle", { url: item.url, title: sync.editor.title })}</p>
                  ) : (
                    <Field id={`${prefix}-private-title`} label={t("githubApp.privateTitle")}>
                      <Input
                        autoComplete="off"
                        maxLength={256}
                        value={sync.editor.title}
                        onChange={(e) => sync.editor?.change(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") e.preventDefault();
                        }}
                      />
                    </Field>
                  ))}
                <Row gap={2} wrap>
                  {a.itemId !== item.id && !a.active && !sync.editor && a.canRead(item) && (
                    <Button type="button" size="sm" variant="ghost" onClick={() => a.open(item)}>
                      {t("githubApp.privateDetails")}
                    </Button>
                  )}
                  {sync.editor?.id === item.id ? (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        disabled={!sync.editor.valid || sync.busy}
                        loading={sync.saving}
                        onClick={sync.editor.submit}
                      >
                        {t(sync.editor.review ? "githubApp.savePrivateTitle" : "githubApp.reviewPrivateTitle")}
                      </Button>
                      <Button type="button" size="sm" variant="ghost" disabled={sync.busy} onClick={sync.editor.cancel}>
                        {t("common.cancel")}
                      </Button>
                    </>
                  ) : sync.canEdit && item.editable && !sync.editor ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={sync.busy}
                      onClick={() => sync.beginEdit(item)}
                    >
                      {t("githubApp.editPrivateTitle")}
                    </Button>
                  ) : null}
                </Row>
              </Stack>
            ))}
          </Stack>
        </Disclosure>
      )}
      {sync.moreItems && (
        <Row>
          <Button type="button" size="sm" variant="ghost" disabled={sync.busy} onClick={sync.moreItems}>
            {t("githubApp.moreIssues")}
          </Button>
        </Row>
      )}
      {sync.titles && (
        <ul className="project-flow__preview">
          {sync.titles.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: one preview page, its lines in GitHub's order
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
      {sync.titles && sync.mode === "two-way" && (
        <label htmlFor={prefix} className="project-flow__check">
          <Checkbox id={prefix} checked={sync.consent} disabled={sync.busy} onCheckedChange={sync.allow} />
          {t("githubApp.syncTitles.consent")}
        </label>
      )}
      {sync.result && <p role="status">{t("githubApp.syncTitles.result", sync.result)}</p>}
      {sync.failed && (
        <p role="alert">
          {sync.reason
            ? errorText(t, sync.reason, i18n.language)
            : t(
                sync.elsewhere
                  ? "githubApp.connectedElsewhere"
                  : sync.stale
                    ? "githubApp.preview_stale"
                    : "githubApp.syncTitles.failed",
              )}
        </p>
      )}
      {!sync.privateMode && (sync.picking || sync.configured || sync.titles || sync.result) && (
        <Row justify="end">
          <Button
            type="button"
            variant="primary"
            disabled={!sync.ready || sync.busy}
            loading={sync.busy && !!sync.titles}
            onClick={sync.submit}
          >
            {t(
              sync.titles
                ? "githubApp.syncTitles.apply"
                : sync.result?.next
                  ? "githubApp.syncTitles.next"
                  : "githubApp.syncTitles.preview",
            )}
          </Button>
        </Row>
      )}
    </Stack>
  );
}
