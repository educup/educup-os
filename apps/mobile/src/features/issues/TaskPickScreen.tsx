import {
  type Actor,
  type IssueColumn,
  projectPaths,
  useIssueColumns,
  useIssueProjectAction,
  useIssueProjects,
  useIssueSprints,
  useIssues,
  useProjectSetup,
} from "@agenteschat/client";
import { TASK_LABELS_MAX } from "@agenteschat/client/lib/bulk-issues";
import { labelChoices, labelOf } from "@agenteschat/client/lib/issue-fields";
import {
  NO_PROJECT,
  PROJECT_COLORS,
  PROJECT_NAME_MAX,
  pickableProjects,
  projectFilterRows,
} from "@agenteschat/client/lib/issue-projects";
import { can } from "@agenteschat/client/lib/permissions";
import { audienceOfKind } from "@agenteschat/client/lib/who-sees";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, TextInput, useWindowDimensions, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  GROUPED_ROW,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  Icon,
  SearchField,
  SHEET_GAP,
} from "@/ui";
import { AGENT_SEARCH_FROM, agentsMatching } from "../dashboards/logic";
import { Gap, SettingsPage } from "../settings/parts";
import { Face } from "../shared/Face";
import { useColors, useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { SheetTitle } from "../shared/PromptForm";
import { goBack } from "../shared/parts";
import { useWhoSeesDraft, WhoSeesRows } from "../shared/WhoSees";
import { columnChoices, stageCustomized } from "./logic";
import { ProjectTitles } from "./ProjectTitles";
import { ProjectDot, useColumnLabel } from "./parts";
import { closeTaskPick, sameActor, type TaskPick, taskPickNow, toggleActor } from "./pick";

/** A face filling the rows' leading column (36 on iOS, Android's 40), as the "Nobody" tile beside it does. */
const FACE = GROUPED_ROW.lead;

/**
 * A task's field, pushed from where it is set (ADR 0135: screens, never a list opened in place): who does it, its
 * project, its column, who sees it, or Tarefas' project filter. A single choice goes back on its tap with the check on
 * the one in use; who does it and who sees it write back as each option is tapped and go back with the bar's back.
 */
export function TaskPickScreen() {
  // The pick this screen was pushed for, taken as it opens: one started for the next screen while this one slides away
  // isn't its own.
  const [pick] = useState(taskPickNow);
  useEffect(() => {
    // Opened with nothing to pick for (its address on its own): back.
    if (!pick) goBack("/issues");
    // The pick ends with its screen, however it closes.
    return () => closeTaskPick(pick);
  }, [pick]);
  return pick ? <Picked pick={pick} /> : null;
}

/** The way out of the sheet a pick shows in; null on its own screen. */
const PickSheet = createContext<(() => void) | null>(null);

/** The same pick as a step of a sheet (a task's quick changes, in the list): `close` goes back to the step before. */
export function TaskPickStep({ pick, close }: { pick: TaskPick; close: () => void }) {
  return (
    <PickSheet value={close}>
      <Picked pick={pick} />
    </PickSheet>
  );
}

function Picked({ pick }: { pick: TaskPick }) {
  if (pick.what === "who") return <WhoPick pick={pick} />;
  if (pick.what === "project" || pick.what === "projectFilter") return <ProjectPick pick={pick} />;
  if (pick.what === "column") return <ColumnPick pick={pick} />;
  if (pick.what === "repository") return <RepositoryPick pick={pick} />;
  if (pick.what === "labels" || pick.what === "label") return <LabelsPick pick={pick} />;
  return <SeesPick pick={pick} />;
}

/** Leaves the pick: its step of the sheet, or its screen. */
function useGoBack(): (fallback?: "/issues") => void {
  const close = useContext(PickSheet);
  return close ? () => close() : goBack;
}

/** One choice made: back to where it was asked. */
function useChose() {
  const back = useGoBack();
  return (apply: () => void) => {
    apply();
    back("/issues");
  };
}

/** How much of the screen a step with a search keeps, so the sheet doesn't jump at each letter. */
const SEARCH_ROOM = 0.6;

/** A pick's page: the settings' own on its screen; in a sheet its title over the rows, and the bar's word a button. */
function PickPage({
  title,
  action,
  search = false,
  children,
}: {
  title: string;
  action?: { label: string; onPress: () => void };
  search?: boolean;
  children: ReactNode;
}) {
  const inSheet = useContext(PickSheet) !== null;
  const { height } = useWindowDimensions();
  if (!inSheet)
    return (
      <SettingsPage title={title} {...(action ? { action } : {})}>
        {children}
      </SettingsPage>
    );
  return (
    <View style={[styles.step, search ? { minHeight: height * SEARCH_ROOM } : null]}>
      <SheetTitle title={title} />
      <View>{children}</View>
      {action ? <Button variant="primary" wide label={action.label} onPress={action.onPress} /> : null}
    </View>
  );
}

/**
 * Who does it, several at once (ADR 0188): the agents the person can talk to (a search past a handful), then me and
 * whoever had the task already, then nobody, with a check on each one that has it. A tap adds one or takes one off and
 * is written back at once; the screen stays open for the next, and the bar's back (or "Pronto") goes back with it.
 */
function WhoPick({ pick }: { pick: Extract<TaskPick, { what: "who" }> }) {
  const { t } = useTranslation();
  const goBack = useGoBack();
  const dir = useDirectory();
  const meId = useMeId();
  const [query, setQuery] = useState("");
  // What the rows show is what was tapped: a task itself comes back with it a moment later.
  const [list, setList] = useState<Actor[]>(() => [...pick.value]);
  const agents = useMemo(() => dir.agents.filter((a) => a.canTalk !== false), [dir.agents]);
  const shown = useMemo(() => agentsMatching(agents, query), [agents, query]);
  // Whoever had it and isn't offered above (someone else, an agent I can't talk to) stays listed, to take off or back.
  const others = useMemo(
    () => pick.value.filter((a) => (a.type === "agent" ? !agents.some((g) => g.id === a.id) : a.id !== meId)),
    [pick.value, agents, meId],
  );
  const set = (next: Actor[]) => {
    const was = list;
    setList(next);
    // A save that failed takes its tap back, unless another one came since.
    Promise.resolve(pick.apply(next, was)).catch(() => setList((now) => (now === next ? was : now)));
  };
  const row = (who: Actor | null, label: string, sub?: string | null) => (
    <GroupedRow
      key={who ? `${who.type}:${who.id}` : "nobody"}
      {...(who ? { leading: <Face who={who} size={FACE} live={false} /> } : { icon: "circle" as const })}
      label={label}
      {...(sub ? { sub } : {})}
      checked={who ? list.some((a) => sameActor(a, who)) : list.length === 0}
      many
      onPress={() => {
        if (who) set(toggleActor(list, who));
        else if (list.length > 0) set([]);
      }}
    />
  );
  return (
    <PickPage
      title={t("mobile.issues.form.who")}
      action={{ label: t("mobile.common.done"), onPress: () => goBack() }}
      search={agents.length >= AGENT_SEARCH_FROM}
    >
      {agents.length >= AGENT_SEARCH_FROM ? (
        <View style={styles.search}>
          <SearchField
            value={query}
            onChangeText={setQuery}
            placeholder={t("mobile.dashboards.agentPick.search")}
            accessibilityLabel={t("mobile.dashboards.agentPick.search")}
          />
        </View>
      ) : (
        <Gap />
      )}
      {shown.length > 0 ? (
        <GroupedList>{shown.map((a) => row({ type: "agent", id: a.id }, a.name, a.role))}</GroupedList>
      ) : query ? (
        <GroupedFooter>{t("mobile.dashboards.agentPick.noMatch")}</GroupedFooter>
      ) : null}
      {query ? null : (
        <>
          <Gap />
          <GroupedList>
            {meId ? row({ type: "person", id: meId }, t("mobile.issues.you")) : null}
            {others.map((who) =>
              row(who, dir.nameOf(who), who.type === "agent" ? dir.agentById.get(who.id)?.role : null),
            )}
            {row(null, t("mobile.issues.nobody"))}
          </GroupedList>
        </>
      )}
    </PickPage>
  );
}

/**
 * A project: a task's (the ones in use, its own even archived, then "Sem projeto"), or Tarefas' filter ("Todos os
 * projetos", the ones in use, "Sem projeto", the archived ones marked).
 */
function ProjectPick({ pick }: { pick: Extract<TaskPick, { what: "project" | "projectFilter" }> }) {
  const { t } = useTranslation();
  const chose = useChose();
  const c = useColors();
  const { org } = useOrg();
  const projects = useIssueProjects(useOrgId()).data?.projects ?? [];
  const [creating, setCreating] = useState(false);
  if (creating && pick.what === "projectFilter" && can(org, "post"))
    return <NewProject done={(id) => chose(() => pick.apply(id))} />;
  const rows: ProjectRow[] =
    pick.what === "project"
      ? [
          ...pickableProjects(projects, pick.value).map((p) => ({
            key: p.id,
            label: p.name,
            leading: <ProjectDot color={p.color} />,
            on: p.id === pick.value?.id,
            choose: () => pick.apply(p.id),
          })),
          {
            key: NO_PROJECT,
            label: t("issues.projects.none"),
            leading: <ProjectDot />,
            on: pick.value === null,
            choose: () => pick.apply(null),
          },
        ]
      : [
          { key: "", label: t("issues.projects.all"), leading: <Icon name="issue" size={20} color={c.muted} /> },
          ...projectFilterRows(projects).map((p) =>
            p
              ? {
                  key: p.id,
                  label: p.name,
                  leading: <ProjectDot color={p.color} />,
                  ...(p.archived ? { sub: t("issues.projects.archivedMark") } : {}),
                }
              : { key: NO_PROJECT, label: t("issues.projects.none"), leading: <ProjectDot /> },
          ),
        ].map((r) => ({ ...r, on: r.key === pick.value, choose: () => pick.apply(r.key) }));
  return (
    <PickPage title={t("issues.projects.label")}>
      <Gap />
      <GroupedList>
        {pick.what === "projectFilter" && can(org, "post") && (
          <GroupedRow label={t("issues.projects.new")} onPress={() => setCreating(true)} />
        )}
        {rows.map((r) => (
          <GroupedRow
            key={r.key || "all"}
            leading={r.leading}
            label={r.label}
            {...(r.sub ? { sub: r.sub } : {})}
            checked={r.on}
            onPress={() => chose(r.choose)}
          />
        ))}
      </GroupedList>
      {pick.what === "projectFilter" && pick.value && pick.value !== NO_PROJECT && can(org, "manage_connectors") && (
        <ProjectTitles key={pick.value} projectId={pick.value} />
      )}
    </PickPage>
  );
}

interface ProjectRow {
  key: string;
  label: string;
  /** Its color's dot ("Sem projeto": the hollow ring); every task: the list's mark. */
  leading: ReactNode;
  sub?: string;
  on: boolean;
  choose: () => void;
}

/** The repositories of a project shared from GitHub, each saying when anyone can read it. */
function RepositoryPick({ pick }: { pick: Extract<TaskPick, { what: "repository" }> }) {
  const { t } = useTranslation();
  const chose = useChose();
  return (
    <SettingsPage title={t("issues.form.repository")}>
      <Gap />
      <GroupedList>
        {pick.repositories.map((r) => (
          <GroupedRow
            key={r.id}
            icon={r.private ? "lock" : "globe"}
            label={r.name}
            labelLines={0}
            {...(r.private ? {} : { sub: t("githubApp.repoPublic") })}
            checked={r.id === pick.value}
            onPress={() => chose(() => pick.apply(r.id))}
          />
        ))}
      </GroupedList>
    </SettingsPage>
  );
}

/**
 * A task's labels: the ones its GitHub repositories and the workspace's tasks have, the task's own first, and a new one
 * as it is typed in the search. A tap adds one or takes one off and is written back at once; one label for several
 * tasks is a single choice, which goes back on its tap.
 */
function LabelsPick({ pick }: { pick: Extract<TaskPick, { what: "labels" | "label" }> }) {
  const { t } = useTranslation();
  const goBack = useGoBack();
  const chose = useChose();
  const orgId = useOrgId();
  const tasks = useIssues(orgId).data ?? [];
  const fields = useIssueSprints(orgId).data?.find((p) => p.projectId === pick.projectId)?.fields;
  const [query, setQuery] = useState("");
  const [list, setList] = useState<string[]>(() => [...pick.value]);
  const choices = labelChoices(fields, [...tasks, { labels: [...pick.value, ...list] }]);
  const typed = labelOf(query);
  const shown = choices
    .filter((l) => l.id.includes(query.trim().toLowerCase()))
    .sort((a, b) => Number(pick.value.includes(b.id)) - Number(pick.value.includes(a.id)));
  const toggle = (id: string) => {
    if (pick.what === "label") return chose(() => pick.apply(id));
    const next = list.includes(id) ? list.filter((l) => l !== id) : [...list, id].slice(0, TASK_LABELS_MAX);
    setList(next);
    setQuery("");
    pick.apply(next);
  };
  return (
    <PickPage
      title={t("issues.labels.title")}
      {...(pick.what === "labels" ? { action: { label: t("mobile.common.done"), onPress: () => goBack() } } : {})}
      search
    >
      <SearchField
        value={query}
        onChangeText={setQuery}
        placeholder={t("issues.labels.placeholder")}
        accessibilityLabel={t("issues.labels.placeholder")}
        returnKeyType="done"
      />
      <Gap />
      <GroupedList>
        {typed && !choices.some((l) => l.id === typed) ? (
          <GroupedRow icon="plus" label={t("issues.labels.create", { label: typed })} onPress={() => toggle(typed)} />
        ) : null}
        {shown.map((l) => (
          <GroupedRow
            key={l.id}
            leading={<ProjectDot color={l.color} />}
            label={l.name}
            labelLines={0}
            {...(pick.what === "labels" ? { checked: list.includes(l.id), many: true } : {})}
            onPress={() => toggle(l.id)}
          />
        ))}
      </GroupedList>
    </PickPage>
  );
}

/** A column: the board's columns under their stage; a board that isn't customized shows just the stages. */
function ColumnPick({ pick }: { pick: Extract<TaskPick, { what: "column" }> }) {
  const { t } = useTranslation();
  const chose = useChose();
  const columns = useIssueColumns(useOrgId()).data ?? [];
  const columnLabel = useColumnLabel();
  const stages = columnChoices(columns);
  const row = (c: IssueColumn) => (
    <GroupedRow
      key={c.id}
      label={columnLabel(c)}
      labelLines={0}
      checked={c.id === pick.value}
      onPress={() => chose(() => pick.apply(c))}
    />
  );
  return (
    <PickPage title={t("issues.column")}>
      {stages.some((s) => stageCustomized(s.columns)) ? (
        stages.map((s) => (
          <View key={s.stage}>
            <GroupedHeader>{t(`mobile.issues.section.${s.stage}`)}</GroupedHeader>
            <GroupedList>{s.columns.map(row)}</GroupedList>
          </View>
        ))
      ) : (
        <>
          <Gap />
          <GroupedList>{stages.flatMap((s) => s.columns.map(row))}</GroupedList>
        </>
      )}
    </PickPage>
  );
}

/** Who sees the task being written: the three options, the people under them; each tap is written back. */
function SeesPick({ pick }: { pick: Extract<TaskPick, { what: "sees" }> }) {
  const { t } = useTranslation();
  const meId = useMeId() ?? "";
  const draft = useWhoSeesDraft(pick.value);
  const { apply } = pick;
  const { kind, picked } = draft;
  useEffect(() => {
    apply(audienceOfKind(kind, [...picked], meId));
  }, [apply, kind, picked, meId]);
  return (
    <SettingsPage title={t("whoSees.label")} action={{ label: t("mobile.common.done"), onPress: () => goBack() }}>
      <Gap />
      <View style={styles.sees}>
        <WhoSeesRows draft={draft} />
      </View>
      <GroupedFooter>{t("whoSees.admins")}</GroupedFooter>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  step: { gap: SHEET_GAP },
  search: { paddingTop: 8, paddingBottom: 12 },
  sees: { gap: 12 },
});

function NewProject({ done }: { done: (id: string) => void }) {
  const { org } = useOrg();
  const { t } = useTranslation();
  const c = useColors();
  const manager = can(org, "manage_connectors") && can(org, "post");
  const setup = useProjectSetup(useOrgId(), manager);
  const action = useIssueProjectAction(useOrgId());
  const [name, rename] = useState("");
  const [color, pick] = useState<string>(PROJECT_COLORS[0] ?? "blue");
  const local = setup.local;
  if (local)
    return (
      <SettingsPage title={local.name}>
        <GroupedFooter>
          {t(
            `githubApp.setup.${setup.stage === "private" ? "publishFailed" : setup.stage === "setup" ? "saving" : setup.stage}`,
          )}
        </GroupedFooter>
        {setup.stage === "configure" && manager && <ProjectTitles projectId={local.id} initial={setup.initial} />}
        {["check", "private", "failed"].includes(setup.stage) && (
          <GroupedRow label={t("githubApp.setup.connect")} onPress={setup.fallback} />
        )}
        {["failed", "private"].includes(setup.stage) && (
          <GroupedRow label={t("common.retry")} onPress={() => void setup.begin(local)} />
        )}
        <GroupedRow
          disabled={setup.stage === "saving"}
          label={t("githubApp.setup.finish")}
          onPress={() => done(local.id)}
        />
      </SettingsPage>
    );
  return (
    <SettingsPage title={t("issues.projects.new")}>
      {manager && (
        <GroupedList>
          {projectPaths.map((path) => (
            <GroupedRow
              key={path}
              label={t(`githubApp.setup.${path}`)}
              sub={t(`githubApp.setup.${path}Hint`)}
              checked={path === setup.path}
              disabled={action.isPending}
              onPress={() => setup.choose(path)}
            />
          ))}
        </GroupedList>
      )}
      {setup.unavailable && <GroupedFooter>{t("githubApp.setup.unavailable")}</GroupedFooter>}
      {setup.path === "create" && (
        <>
          <GroupedHeader>{t("githubApp.pickOrg")}</GroupedHeader>
          {setup.organizations.map((i) => (
            <GroupedRow
              key={i.installationId}
              label={i.accountLogin}
              checked={setup.installation === String(i.installationId)}
              disabled={action.isPending}
              onPress={() => setup.install(String(i.installationId))}
            />
          ))}
          <GroupedHeader>{t("githubApp.setup.visibility")}</GroupedHeader>
          {(["private", "public"] as const).map((v) => (
            <GroupedRow
              key={v}
              label={t(`githubApp.setup.${v}`)}
              checked={setup.visibility === v}
              disabled={action.isPending}
              onPress={() => setup.publish(v)}
            />
          ))}
        </>
      )}
      <GroupedHeader>{t("rolesPage.name")}</GroupedHeader>
      <TextInput
        accessibilityLabel={t("rolesPage.name")}
        style={{ color: c.ink, padding: 12 }}
        editable={!action.isPending}
        value={name}
        maxLength={PROJECT_NAME_MAX}
        onChangeText={rename}
      />
      <GroupedHeader>{t("rolesPage.color")}</GroupedHeader>
      <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
        {PROJECT_COLORS.map((v) => (
          <Pressable
            key={v}
            disabled={action.isPending}
            accessibilityLabel={t("rolesPage.colorOf", { color: v })}
            accessibilityRole="radio"
            accessibilityState={{ checked: color === v }}
            style={{
              width: 44,
              height: 44,
              alignItems: "center",
              justifyContent: "center",
              borderRadius: 22,
              borderWidth: v === color ? 1 : 0,
              borderColor: c.ink,
            }}
            onPress={() => pick(v)}
          >
            <ProjectDot color={v} />
          </Pressable>
        ))}
      </View>
      <GroupedRow
        label={
          setup.path === "create"
            ? t("githubApp.setup.create")
            : setup.path === "connect"
              ? t("githubApp.setup.next")
              : t("issues.projects.create")
        }
        disabled={!name.trim() || !setup.allowed || action.isPending}
        onPress={() =>
          action.mutate(
            { type: "create", name: name.trim(), color },
            {
              onSuccess: (saved) => {
                if (saved) {
                  if (setup.path === "empty") done(saved.id);
                  else void setup.begin(saved);
                }
              },
            },
          )
        }
      />
    </SettingsPage>
  );
}
