import type { IssueProject, IssueProjectRef, IssueProjects } from "@agenteschat/client";
import {
  type ProjectStart,
  projectPaths,
  useIssueProjectAction,
  useIssueProjects,
  useProjectSetup,
  useProjectTitles,
} from "@agenteschat/client";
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
  Radio,
  RadioCard,
  RadioGroup,
} from "@agenteschat/ui";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFilterCopy } from "@/components/filters";
import { useOrg } from "@/components/org-context";
import { PrivateIssue } from "./PrivateIssue";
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
          <p role="status">
            {t(
              `githubApp.setup.${setup.stage === "private" ? "publishFailed" : setup.stage === "setup" ? "saving" : setup.stage}`,
            )}
          </p>
          {setup.stage === "configure" && manager && (
            <ProjectTitles orgId={org.id} projectId={savedProject.id} initial={setup.initial} expanded />
          )}
        </DialogBody>
        <DialogFooter>
          {["failed", "check", "private"].includes(setup.stage) && (
            <Button onClick={setup.fallback}>{t("githubApp.setup.connect")}</Button>
          )}
          {["failed", "private"].includes(setup.stage) && (
            <Button onClick={() => void setup.begin(savedProject)}>{t("common.retry")}</Button>
          )}
          <Button onClick={finish} disabled={setup.stage === "saving"}>
            {t("githubApp.setup.finish")}
          </Button>
        </DialogFooter>
      </Dialog>
    );
  const color = picked ?? freeColor(projects);
  const save = () => {
    const value = name.trim();
    if (!value || action.isPending || !setup.allowed) return;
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
              <div className="project-paths">
                <RadioGroup aria-label={t("issues.projects.new")} value={setup.path} onValueChange={setup.choose}>
                  {projectPaths.map((path) => (
                    <RadioCard
                      key={path}
                      id={pathId + path}
                      value={path}
                      checked={setup.path === path}
                      title={t(`githubApp.setup.${path}`)}
                      description={t(`githubApp.setup.${path}Hint`)}
                    />
                  ))}
                </RadioGroup>
                {setup.unavailable && <p>{t("githubApp.setup.unavailable")}</p>}
                {setup.path === "create" && (
                  <>
                    <label>
                      {t("githubApp.pickOrg")}
                      <select value={setup.installation} onChange={(e) => setup.install(e.target.value)}>
                        <option value="">—</option>
                        {setup.organizations.map((i) => (
                          <option key={i.installationId} value={i.installationId}>
                            {i.accountLogin}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      {t("githubApp.setup.visibility")}
                      <select
                        value={setup.visibility}
                        onChange={(e) => setup.publish(e.target.value === "public" ? "public" : "private")}
                      >
                        <option value="private">{t("githubApp.setup.private")}</option>
                        <option value="public">{t("githubApp.setup.public")}</option>
                      </select>
                    </label>
                  </>
                )}
              </div>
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
              <ProjectTitles key={project.id} orgId={org.id} projectId={project.id} />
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
            disabled={!name.trim() || action.isPending || !setup.allowed}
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

export function ProjectTitles({
  orgId,
  projectId,
  initial,
  expanded,
}: {
  orgId: string;
  projectId: string;
  initial?: ProjectStart;
  expanded?: boolean;
}) {
  const { t } = useTranslation();
  const sync = useProjectTitles(orgId, projectId, (key) => t(key as "githubApp.pickTask"), initial);
  const a = sync.privateActions;
  const prefix = useId();
  return (
    <Disclosure defaultOpen={expanded} summary={t("githubApp.syncTitles.heading")}>
      <p>{t("githubApp.syncTitles.hint")}</p>
      {sync.searchable && (
        <Field id={prefix + "-filter"} label={t("githubApp.findProject")}>
          <Input value={sync.filter} onChange={(e) => sync.search(e.target.value)} />
        </Field>
      )}
      {sync.scopeControls && (
        <div className="project-paths">
          <strong>{t("githubApp.range.heading")}</strong>
          <RadioGroup
            aria-label={t("githubApp.range.heading")}
            value={sync.scopeControls.options.find((o) => o.checked)?.value ?? "active"}
            onValueChange={(value) => sync.scopeControls?.options.find((o) => o.value === value)?.pick()}
          >
            {sync.scopeControls.options.map((o) => (
              <RadioCard
                key={o.value}
                id={prefix + o.value}
                value={o.value}
                checked={o.checked}
                disabled={sync.busy}
                title={o.label}
              />
            ))}
          </RadioGroup>
          {sync.scopeControls.inputs.map((f) => (
            <Field key={f.field} id={prefix + f.field} label={f.label}>
              <Input value={f.value} disabled={sync.busy} onChange={(e) => f.change(e.target.value)} />
            </Field>
          ))}
          <Button
            type="button"
            disabled={sync.busy || !sync.scopeControls.enabled}
            onClick={sync.scopeControls.preview}
          >
            {t("githubApp.range.preview")}
          </Button>
          <p role="status">{sync.scopeControls.summary ?? t("githubApp.range.hint")}</p>
        </div>
      )}
      {sync.groups.map((g) => (
        <div key={g.id}>
          <p>{g.label}</p>
          {g.options.map((o) => (
            <Button
              key={o.id}
              wrap
              type="button"
              variant={o.checked ? "primary" : "ghost"}
              aria-pressed={o.checked}
              disabled={sync.busy}
              onClick={o.pick}
            >
              {o.label}
            </Button>
          ))}
        </div>
      ))}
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
          <Button type="button" onClick={() => a.open()}>
            {t("githubApp.private_create")}
          </Button>
        ))}
      {sync.liveItems.map((item) => (
        <div key={item.id}>
          <p>
            <a href={item.url} target="_blank" rel="noopener noreferrer">
              {item.title}
            </a>{" "}
            · {[item.repository, item.status].filter(Boolean).join(" · ")}
          </p>
          {a.itemId === item.id ? (
            <PrivateIssue actions={a} />
          ) : !a.active && !sync.editor && a.canRead(item) ? (
            <Button type="button" variant="ghost" onClick={() => a.open(item)}>
              {t("githubApp.privateDetails")}
            </Button>
          ) : null}
          {sync.editor?.id === item.id ? (
            <>
              {sync.editor.review ? (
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
              )}
              <Button
                type="button"
                disabled={!sync.editor.valid || sync.busy}
                loading={sync.saving}
                onClick={sync.editor.submit}
              >
                {t(sync.editor.review ? "githubApp.savePrivateTitle" : "githubApp.reviewPrivateTitle")}
              </Button>
              <Button type="button" variant="ghost" disabled={sync.busy} onClick={sync.editor.cancel}>
                {t("common.cancel")}
              </Button>
            </>
          ) : sync.canEdit && item.editable && !sync.editor ? (
            <Button type="button" variant="ghost" disabled={sync.busy} onClick={() => sync.beginEdit(item)}>
              {t("githubApp.editPrivateTitle")}
            </Button>
          ) : null}
        </div>
      ))}
      {!sync.privateMode && !sync.configured && (
        <RadioGroup aria-label={t("githubApp.syncTitles.hint")} value={sync.mode} onValueChange={sync.choose}>
          {(["once", "inbound", "two-way"] as const).map((m) => (
            <label key={m} htmlFor={`${prefix}-${m}`} style={{ display: "block" }}>
              <Radio id={`${prefix}-${m}`} value={m} disabled={sync.busy} />
              {t(`githubApp.syncTitles.${m}`)}
            </label>
          ))}
        </RadioGroup>
      )}{" "}
      {sync.titles && <p style={{ whiteSpace: "pre-line" }}>{sync.titles.join("\n")}</p>}
      {sync.titles && sync.mode === "two-way" && (
        <label htmlFor={prefix}>
          <Checkbox id={prefix} checked={sync.consent} disabled={sync.busy} onCheckedChange={sync.allow} />
          {t("githubApp.syncTitles.consent")}
        </label>
      )}
      {sync.result && <p>{t("githubApp.syncTitles.result", sync.result)}</p>}
      {sync.failed && (
        <p role="alert">
          {t(
            sync.elsewhere
              ? "githubApp.connectedElsewhere"
              : sync.stale
                ? "githubApp.preview_stale"
                : "githubApp.syncTitles.failed",
          )}
        </p>
      )}
      {!sync.privateMode && (
        <Button type="button" disabled={!sync.ready || sync.busy} onClick={sync.submit}>
          {t(
            sync.titles
              ? "githubApp.syncTitles.apply"
              : sync.result?.next
                ? "githubApp.syncTitles.next"
                : "githubApp.syncTitles.preview",
          )}
        </Button>
      )}
    </Disclosure>
  );
}
