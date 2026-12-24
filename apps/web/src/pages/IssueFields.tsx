import type { Issue, IssuePatch, IssuePriority, IssueStatus, ProjectField } from "@agenteschat/client";
import { useIssue, useIssueAction, useIssues } from "@agenteschat/client";
import {
  byUrgency,
  labelChoices,
  labelOf,
  optionOfLevel,
  priorityScale,
  selectFields,
} from "@agenteschat/client/lib/issue-fields";
import {
  Button,
  Chip,
  ChipField,
  CloseButton,
  ColorDot,
  DetailsSection,
  Dialog,
  DialogBody,
  DialogFooter,
  Icon,
  Input,
  Menu,
  MenuCheckboxItem,
  SearchSelect,
  Select,
} from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "@/components/AgentAvatar";
import { useActors } from "@/components/actors";
import { useOrg } from "@/components/org-context";
import { isOpen, PRIORITIES, STATUS_ICON } from "@/lib/issues";
import { AssigneeFaces } from "./IssueAssignees";
import { useSprints } from "./IssueSprints";
import { PRIORITY_ICON } from "./IssuesToolbar";

const NONE = "none";

/**
 * A task's priority and its project's other fields (ADR 0327), each a select in the props line. A project shared from
 * GitHub has its own scale, by its own names and colors; any other has the workspace's three.
 */
export function FieldSelects({ issue: i, onChange }: { issue: Issue; onChange: (patch: IssuePatch) => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const fields = useSprints(org.id).of(i.project?.id)?.fields;
  const scale = priorityScale(fields);
  const choice = (field: ProjectField, name: string, options: ProjectField["options"]) => (
    <span key={field.id} className="issue-prop" title={name}>
      <Select
        size="sm"
        aria-label={name}
        value={i.fields?.find((f) => f.id === field.id)?.value.id ?? NONE}
        onValueChange={(v) => onChange({ fields: { [field.id]: v === NONE ? null : v } })}
        options={[
          ...options.map((o) => ({ value: o.id, label: o.name, leading: <ColorDot color={o.color} /> })),
          { value: NONE, label: t("issues.fields.none", { field: name }), leading: <ColorDot /> },
        ]}
      />
    </span>
  );
  return (
    <>
      {scale ? (
        choice(scale, t("issues.form.priority"), byUrgency(scale))
      ) : (
        <span className="issue-prop" title={t("issues.form.priority")}>
          <Select
            size="sm"
            aria-label={t("issues.form.priority")}
            value={i.priority}
            onValueChange={(v) => onChange({ priority: v as IssuePriority })}
            options={PRIORITIES.map((p) => ({
              value: p,
              label: t(`issues.priority.${p}`),
              leading: <Icon name={PRIORITY_ICON[p]} size={16} />,
            }))}
          />
        </span>
      )}
      {selectFields(fields).map((f) => choice(f, f.name, f.options))}
    </>
  );
}

/** The fields of a task being made: the scale's option for a normal one until someone picks, nothing in the others. */
export function useNewFields(projectId: string | null | undefined) {
  const { org } = useOrg();
  const fields = useSprints(org.id).of(projectId)?.fields;
  const [picked, setPicked] = useState<Record<string, string | null>>({});
  const scale = priorityScale(fields);
  const chosenIn = (field: ProjectField) =>
    picked[field.id] !== undefined
      ? field.options.find((o) => o.id === picked[field.id])
      : field.kind === "priority"
        ? optionOfLevel(field, "normal")
        : undefined;
  const all = [...(scale ? [scale] : []), ...selectFields(fields)];
  return {
    scale,
    all,
    fields,
    chosenIn,
    pick: (field: ProjectField, id: string | null) => setPicked((was) => ({ ...was, [field.id]: id })),
    reset: () => setPicked({}),
    /** What making the task sends: nothing for a project with no fields of its own. */
    input: all.length ? { fields: Object.fromEntries(all.map((f) => [f.id, chosenIn(f)?.id ?? null])) } : {},
  };
}

export function NewFieldMenus({ value }: { value: ReturnType<typeof useNewFields> }) {
  const { t } = useTranslation();
  return value.all.map((field) => {
    const name = field.kind === "priority" ? t("issues.form.priority") : field.name;
    const chosen = value.chosenIn(field);
    const options = field.kind === "priority" ? byUrgency(field) : field.options;
    return (
      <Menu
        key={field.id}
        label={name}
        trigger={
          <Button
            size="sm"
            icon={chosen ? undefined : field.kind === "priority" ? "flag" : "marker"}
            aria-label={chosen ? `${name}: ${chosen.name}` : name}
          >
            {chosen && <ColorDot color={chosen.color} />}
            {chosen?.name ?? name}
          </Button>
        }
      >
        {[...options, null].map((o) => (
          <MenuCheckboxItem
            key={o?.id ?? NONE}
            closes
            checked={(o?.id ?? null) === (chosen?.id ?? null)}
            onCheckedChange={() => value.pick(field, o?.id ?? null)}
            leading={<ColorDot color={o?.color} />}
          >
            {o?.name ?? t("issues.fields.none", { field: name })}
          </MenuCheckboxItem>
        ))}
      </Menu>
    );
  });
}

/**
 * A task's labels as the button that changes them. It opens a field that searches the ones its GitHub repositories and
 * the workspace's tasks have, and takes a new one as it is typed. Each change is told at once.
 */
export function LabelsField({
  value,
  projectId,
  beside = false,
  onChange,
}: {
  value: string[];
  projectId: string | null | undefined;
  /** The labels stand beside it: it doesn't count them. */
  beside?: boolean;
  onChange: (labels: string[]) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const label = t("issues.labels.title");
  return (
    <>
      <Button
        size="sm"
        icon="pin"
        aria-label={value.length ? `${label}: ${value.join(", ")}` : label}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {value.length && !beside ? t("issues.labels.count", { count: value.length }) : label}
      </Button>
      {open && <LabelsDialog value={value} projectId={projectId} onChange={onChange} onClose={() => setOpen(false)} />}
    </>
  );
}

/** As many as a task holds (mirror of `cleanLabels`, packages/engine/src/issues.ts). */
const LABELS_MAX = 20;

function LabelsDialog({ onClose, ...picker }: Parameters<typeof LabelsPicker>[0] & { onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("issues.labels.title")}
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogBody>
        <LabelsPicker {...picker} />
      </DialogBody>
      <DialogFooter bar>
        <Button variant="primary" onClick={onClose}>
          {t("issues.assignees.done")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/** The labels a task has and the ones it may take, with a field that searches them and makes new ones. */
export function LabelsPicker({
  value,
  projectId,
  onChange,
}: {
  value: string[];
  projectId: string | null | undefined;
  onChange: (labels: string[]) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const tasks = useIssues(org.id).data ?? [];
  const choices = labelChoices(useSprints(org.id).of(projectId)?.fields, [...tasks, { labels: value }]);
  // What was just picked shows until the task comes back with it: each pick saves at once, the next builds on it.
  const [list, setList] = useState(value);
  const [draft, setDraft] = useState("");
  const set = (next: string[]) => {
    const labels = [...new Set(next)].slice(0, LABELS_MAX);
    setList(labels);
    setDraft("");
    onChange(labels);
  };
  const typed = labelOf(draft);
  const colorOf = (id: string) => choices.find((c) => c.id === id)?.color;
  return (
    <ChipField
      tokens={list.map((l) => ({
        key: l,
        label: choices.find((c) => c.id === l)?.name ?? l,
        leading: <ColorDot color={colorOf(l)} />,
        removeLabel: t("issues.labels.remove", { label: l }),
      }))}
      onRemove={(l) => set(list.filter((x) => x !== l))}
      placeholder={t("issues.labels.placeholder")}
      draft={draft}
      onDraftChange={setDraft}
      listLabel={t("issues.labels.title")}
      options={[
        ...choices.map((c) => ({
          value: c.id,
          label: c.name,
          leading: <ColorDot color={c.color} />,
          picked: list.includes(c.id),
        })),
        ...(typed && !choices.some((c) => c.id === typed)
          ? [
              {
                value: typed,
                label: t("issues.labels.create", { label: typed }),
                leading: <Icon name="plus" size={16} />,
              },
            ]
          : []),
      ]}
      onPick={({ value: l }) => set(list.includes(l) ? list.filter((x) => x !== l) : [...list, l])}
    />
  );
}

const taskOption = (x: { id: string; number: number; title: string; status: IssueStatus }) => ({
  value: x.id,
  label: `#${x.number} ${x.title}`,
  leading: <Icon name={STATUS_ICON[x.status]} size={16} />,
});

/** The task this one is a sub-task of, picked from its project's, or none. */
export function ParentField({
  issue: i,
  onChange,
}: {
  issue: Issue;
  onChange: (parentIssueId: string | null) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const list = useIssues(org.id, "", i.project?.id ?? NONE).data ?? [];
  const parent = list.find((x) => x.id === i.parentIssueId);
  const under = new Set((i.subIssues ?? []).map((s) => s.id));
  const label = t("issues.parent.label");
  const options = () => [
    ...(i.parentIssueId
      ? [{ value: "", label: t("issues.parent.clear"), leading: <Icon name="close" size={16} /> }]
      : []),
    ...list.filter((x) => x.id !== i.id && !under.has(x.id) && (isOpen(x) || x.id === i.parentIssueId)).map(taskOption),
  ];
  return (
    <SearchSelect
      className="ac-select--sm"
      aria-label={label}
      value={i.parentIssueId ?? ""}
      onValueChange={(v) => onChange(v || null)}
      options={options}
      renderValue={() => (
        <span>
          <span className="ac-select__lead" aria-hidden="true">
            <Icon name="layers" size={16} />
          </span>
          <span className="ac-select__text">
            {parent ? t("issues.parent.value", { number: parent.number }) : label}
          </span>
        </span>
      )}
      labels={{
        search: t("issues.after.search"),
        searchPlaceholder: t("issues.after.search"),
        noResults: t("issues.after.noResults"),
        list: label,
      }}
    />
  );
}

/**
 * A task's sub-tasks, each with its state and who has it, taken out with its ×, and a line to add one: a title makes a
 * new one in the same project. `edits`: who may change the task.
 */
export function SubTasks({ issue: i, edits }: { issue: Issue; edits: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const actors = useActors();
  const action = useIssueAction(org.id);
  const [title, setTitle] = useState("");
  // The board's dialog opens a task of the list, which comes without them.
  const subs = useIssue(org.id, i.number, !i.subIssues).data?.subIssues ?? i.subIssues ?? [];
  if (subs.length === 0 && !edits) return null;
  const add = () => {
    const text = title.trim();
    if (!text || action.isPending) return;
    action.mutate(
      {
        type: "create",
        input: { title: text, parentIssueId: i.id, ...(i.project ? { projectId: i.project.id } : {}) },
      },
      { onSuccess: () => setTitle("") },
    );
  };
  const who = (s: (typeof subs)[number]): ReactNode => {
    const [first, ...others] = s.assignees;
    if (!first) return null;
    if (others.length) return <AssigneeFaces all={s.assignees} size="xs" />;
    return (
      <span className="issue-subl__who">
        <ActorAvatar actor={first} name={actors.name(first)} size="xs" />
        {actors.name(first)}
      </span>
    );
  };
  return (
    <DetailsSection title={t("issues.subIssues", { count: subs.length })}>
      <ul className="issue-subl">
        {subs.map((s) => (
          <li key={s.id}>
            <Link to="/org/$orgId/issues/$number" params={{ orgId: org.id, number: String(s.number) }}>
              <span className="issue-subl__num">#{s.number}</span>
              <span className="issue-subl__tx">{s.title}</span>
              {who(s)}
              <Chip icon={STATUS_ICON[s.status]}>{t(`issues.status.${s.status}`)}</Chip>
            </Link>
            {edits && (
              <CloseButton
                label={t("issues.parent.remove", { number: s.number })}
                onClick={() => action.mutate({ type: "update", id: s.id, patch: { parentIssueId: null } })}
              />
            )}
          </li>
        ))}
      </ul>
      {edits && (
        <form
          className="issue-subl__add"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <Input
            className="issue-subl__title"
            value={title}
            maxLength={300}
            placeholder={t("issues.parent.add")}
            aria-label={t("issues.parent.add")}
            onChange={(e) => setTitle(e.target.value)}
          />
          <Button type="submit" disabled={!title.trim()} loading={action.isPending && title !== ""}>
            {t("issues.parent.create")}
          </Button>
        </form>
      )}
    </DetailsSection>
  );
}
