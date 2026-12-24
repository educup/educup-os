import type { Issue, IssueProjectRef, IssueSprintRef, ProjectSprints } from "@agenteschat/client";
import { useIssueSprints, useSaveSprints } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { urgencies } from "@agenteschat/client/lib/issue-fields";
import {
  bySprintStart,
  followingSprint,
  pickableSprints,
  SPRINT_DAYS_MAX,
  SPRINT_NAME_MAX,
  type SprintMark,
  sprintDates,
  sprintEnd,
  sprintMarks,
} from "@agenteschat/client/lib/sprints";
import { taskColors } from "@agenteschat/client/lib/task-colors";
import {
  Button,
  Chip,
  CloseButton,
  DatePicker,
  Dialog,
  DialogBody,
  DialogFooter,
  EmptyState,
  Field,
  Input,
  Locked,
  Menu,
  MenuCheckboxItem,
  MenuHeading,
  MenuItem,
  MoreMenu,
  Select,
} from "@agenteschat/ui";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToday } from "@/hooks/useAgo";
import { isOpen } from "@/lib/issues";
import { useToast } from "@/lib/toast";
import { usePatchIssue } from "./IssueBoard";

const NONE: ProjectSprints[] = [];

/** The projects' sprints and fields as the tasks' screens read them: by project, by id, and where each is from today. */
export function useSprints(orgId: string) {
  const { data } = useIssueSprints(orgId);
  const today = useToday();
  const projects = data ?? NONE;
  return useMemo(() => {
    const byId = new Map<string, IssueSprintRef & { projectId: string }>();
    for (const p of projects) for (const s of p.sprints) byId.set(s.id, { ...s, projectId: p.projectId });
    return {
      projects,
      byId,
      marks: sprintMarks(projects, today),
      /** How urgent each option of a project's own scale is. */
      ranks: urgencies(projects),
      /** The colors of the stages and labels. */
      colors: taskColors(projects),
      planned: projects.some((p) => p.sprints.length > 0),
      of: (projectId: string | null | undefined) => projects.find((p) => p.projectId === projectId),
    };
  }, [projects, today]);
}

/** "Current", "Next" or "Previous" beside a sprint's name, the current one standing out. */
export function SprintMarkChip({ mark }: { mark: SprintMark | undefined }) {
  const { t } = useTranslation();
  if (!mark) return null;
  return <Chip tone={mark === "current" ? "info" : "neutral"}>{t(`issues.sprints.${mark}`)}</Chip>;
}

const NO_SPRINT = "none";

/** A task's sprint, on its page: none, and its project's around today. Nothing for a project with no sprints. */
/** The sprints a task may be in, "No sprint" first; none for a project without them. */
export function useSprintOptions(issue: Issue) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const today = useToday();
  const { of, marks } = useSprints(org.id);
  const sprints = pickableSprints(of(issue.project?.id)?.sprints ?? [], issue.sprint, today);
  if (sprints.length === 0) return [];
  return [
    { id: null, label: t("issues.sprints.none"), description: undefined },
    ...sprints.map((s) => {
      const mark = marks.get(s.id);
      return {
        id: s.id,
        label: s.name,
        description: [mark && t(`issues.sprints.${mark}`), sprintDates(s, i18n.language, today)]
          .filter(Boolean)
          .join(" · "),
      };
    }),
  ];
}

export function SprintSelect({ issue, onChange }: { issue: Issue; onChange: (sprintId: string | null) => void }) {
  const { t } = useTranslation();
  const options = useSprintOptions(issue);
  if (options.length === 0) return null;
  return (
    <span className="issue-prop" title={t("issues.sprints.label")}>
      <Select
        size="sm"
        aria-label={t("issues.sprints.label")}
        value={issue.sprint?.id ?? NO_SPRINT}
        onValueChange={(v) => onChange(v === NO_SPRINT ? null : v)}
        options={options.map(({ id, ...o }) => ({ value: id ?? NO_SPRINT, ...o }))}
      />
    </span>
  );
}

/** The sprint of a task being made: the current one until someone picks, or none from a column of unplanned work. */
export function useNewSprint(projectId: string | null | undefined, columnId: string | null | undefined) {
  const { org } = useOrg();
  const today = useToday();
  const { of, marks } = useSprints(org.id);
  const project = of(projectId);
  const [picked, setPicked] = useState<{ projectId: string; id: string | null } | null>(null);
  const sprints = pickableSprints(project?.sprints ?? [], null, today);
  const own = picked && picked.projectId === projectId ? picked : null;
  const planned = !columnId || !project?.unplannedColumns.includes(columnId);
  const chosen = own
    ? (project?.sprints.find((s) => s.id === own.id) ?? null)
    : planned
      ? (sprints.find((s) => marks.get(s.id) === "current") ?? null)
      : null;
  return {
    sprints,
    chosen,
    pick: (id: string | null) => projectId && setPicked({ projectId, id }),
    reset: () => setPicked(null),
    /** What making the task sends: nothing for a project with no sprints. */
    input: project && sprints.length > 0 ? { sprintId: chosen?.id ?? null } : {},
  };
}

export function SprintMenu({ value }: { value: ReturnType<typeof useNewSprint> }) {
  const { t, i18n } = useTranslation();
  const today = useToday();
  const { sprints, chosen, pick } = value;
  if (sprints.length === 0) return null;
  const label = t("issues.sprints.label");
  return (
    <Menu
      label={label}
      trigger={
        <Button size="sm" icon="repeat" aria-label={`${label}: ${chosen?.name ?? t("issues.sprints.none")}`}>
          {chosen?.name ?? t("issues.sprints.none")}
        </Button>
      }
    >
      {[...sprints, null].map((s) => (
        <MenuCheckboxItem
          key={s?.id ?? NO_SPRINT}
          closes
          checked={(s?.id ?? null) === (chosen?.id ?? null)}
          onCheckedChange={() => pick(s?.id ?? null)}
          hint={s && sprintDates(s, i18n.language, today)}
        >
          {s?.name ?? t("issues.sprints.none")}
        </MenuCheckboxItem>
      ))}
    </Menu>
  );
}

/**
 * A sprint's ⋯ in the list and the board: its unfinished tasks to another sprint, as a team does when one ends. The
 * finished ones stay: they are what the sprint did.
 */
export function SprintGroupMenu({
  name,
  sprint,
  items,
}: {
  name: string;
  sprint: IssueSprintRef | null;
  items: Issue[];
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const today = useToday();
  const { of, byId } = useSprints(org.id);
  const patch = usePatchIssue();
  const toast = useToast();
  const open = items.filter(isOpen);
  const projectId = sprint ? byId.get(sprint.id)?.projectId : undefined;
  // Tasks with no sprint may be of several projects, each with sprints of its own.
  const projects = new Set(open.map((i) => i.project?.id));
  const target = projectId ?? (projects.size === 1 ? [...projects][0] : undefined);
  const to = pickableSprints(of(target)?.sprints ?? [], null, today).filter((s) => s.id !== sprint?.id);
  if (open.length === 0 || to.length === 0) return null;
  const move = (next: IssueSprintRef | null) => {
    const put = (issue: Issue, s: IssueSprintRef | null, done?: () => void) =>
      patch(issue, { sprintId: s?.id ?? null }, { sprint: s }, done);
    let left = open.length;
    for (const issue of open)
      put(issue, next, () => {
        left -= 1;
        if (left > 0) return;
        toast.show(
          t("issues.sprints.moved", { count: open.length, name: next?.name ?? t("issues.sprints.none") }),
          "info",
          {
            label: t("issues.undo"),
            run: () => {
              for (const i of open) put({ ...i, sprint: next }, sprint);
            },
          },
        );
      });
  };
  return (
    <MoreMenu align="start" label={t("issues.sprints.options", { name })}>
      <MenuHeading>{t("issues.sprints.move", { count: open.length })}</MenuHeading>
      {to.map((s) => (
        <MenuItem key={s.id} icon="repeat" hint={sprintDates(s, i18n.language, today)} onSelect={() => move(s)}>
          {s.name}
        </MenuItem>
      ))}
      {sprint && (
        <MenuItem icon="close" onSelect={() => move(null)}>
          {t("issues.sprints.none")}
        </MenuItem>
      )}
    </MoreMenu>
  );
}

type Draft = Omit<IssueSprintRef, "id"> & { id?: string; key: string };

/**
 * "Sprints" of a project: its own, edited together and saved whole, as GitHub's settings do. In a project shared from
 * GitHub they are only read here, with the way to where they change.
 */
export function SprintsDialog({ project, onClose }: { project: IssueProjectRef; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const today = useToday();
  const { of, marks } = useSprints(org.id);
  const saved = of(project.id);
  const save = useSaveSprints(org.id, project.id);
  const [started] = useState<Draft[]>(() => (saved?.sprints ?? []).map((x) => ({ ...x, key: x.id })));
  const [draft, setDraft] = useState(started);
  const [finished, setFinished] = useState(false);
  const github = saved?.github ?? null;
  const list: Draft[] = github ? (saved?.sprints ?? []).map((s) => ({ ...s, key: s.id })) : draft;
  const over = (s: Draft) => s.id !== undefined && sprintEnd(s) < today && marks.get(s.id) !== "previous";
  const old = list.filter(over);
  const shown = finished ? list : list.filter((s) => !over(s));
  const change = (key: string, next: Partial<Draft>) =>
    setDraft((all) => all.map((s) => (s.key === key ? { ...s, ...next } : s)));
  const add = () =>
    setDraft((all) => [...all, { ...followingSprint(all, t("issues.sprints.label")), key: crypto.randomUUID() }]);
  const valid = draft.every((s) => s.name.trim() && s.days >= 1 && s.days <= SPRINT_DAYS_MAX);
  const submit = () =>
    valid &&
    save.mutate(
      [...draft].sort(bySprintStart).map(({ key: _key, ...s }) => ({ ...s, name: s.name.trim() })),
      { onSuccess: onClose },
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("issues.sprints.title", { project: project.name })}
      description={github ? t("issues.sprints.github") : undefined}
      closeLabel={t("common.close")}
      size="lg"
      unsaved={!github && draft !== started}
    >
      <DialogBody>
        <Locked when={save.isPending}>
          {list.length === 0 && <EmptyState size="inline">{t("issues.sprints.empty")}</EmptyState>}
          {old.length > 0 && (
            <Button variant="ghost" size="sm" aria-expanded={finished} onClick={() => setFinished(!finished)}>
              {t(finished ? "issues.sprints.hideFinished" : "issues.sprints.showFinished", { count: old.length })}
            </Button>
          )}
          <ul className="issue-sprints">
            {shown.map((s) => {
              const mark = s.id ? marks.get(s.id) : undefined;
              return github ? (
                <li key={s.key} className="issue-sprints__row">
                  <b>{s.name}</b>
                  <SprintMarkChip mark={mark} />
                  <span className="issue-sprints__dates">{sprintDates(s, i18n.language, today)}</span>
                </li>
              ) : (
                <li key={s.key} className="issue-sprints__edit">
                  <Field label={t("issues.sprints.name")} id={`sp-name-${s.key}`}>
                    <Input
                      value={s.name}
                      maxLength={SPRINT_NAME_MAX}
                      onChange={(e) => change(s.key, { name: e.target.value })}
                    />
                  </Field>
                  <Field label={t("issues.sprints.start")} id={`sp-start-${s.key}`}>
                    <DatePicker
                      short
                      value={s.startDate}
                      onChange={(startDate) => change(s.key, { startDate })}
                      locale={i18n.language}
                      labels={{
                        previousMonth: t("common.previousMonth"),
                        nextMonth: t("common.nextMonth"),
                        choose: t("common.chooseDate"),
                      }}
                    />
                  </Field>
                  <Field label={t("issues.sprints.days")} id={`sp-days-${s.key}`}>
                    <Input
                      type="number"
                      min={1}
                      max={SPRINT_DAYS_MAX}
                      value={s.days || ""}
                      onChange={(e) => change(s.key, { days: Math.trunc(Number(e.target.value)) })}
                    />
                  </Field>
                  <CloseButton
                    label={t("issues.sprints.remove", { name: s.name })}
                    onClick={() => setDraft((all) => all.filter((x) => x.key !== s.key))}
                  />
                </li>
              );
            })}
          </ul>
          {!github && (
            <Button size="sm" icon="plus" className="issue-sprints__add" onClick={add}>
              {t("issues.sprints.add")}
            </Button>
          )}
          {save.isError && (
            <p role="alert" className="issue-sprints__error">
              {errorText(t, save.error, i18n.language)}
            </p>
          )}
        </Locked>
      </DialogBody>
      <DialogFooter>
        {github ? (
          github.url && (
            <Button asChild icon="external">
              <a href={github.url} target="_blank" rel="noopener noreferrer">
                {t("issues.sprints.openGithub")}
              </a>
            </Button>
          )
        ) : (
          <>
            <Button onClick={onClose}>{t("common.cancel")}</Button>
            <Button variant="primary" disabled={!valid} loading={save.isPending} onClick={submit}>
              {t("common.save")}
            </Button>
          </>
        )}
      </DialogFooter>
    </Dialog>
  );
}
