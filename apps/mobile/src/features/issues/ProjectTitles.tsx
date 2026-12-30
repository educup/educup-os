import { type ProjectGroupSection, type ProjectStart, useProjectTitles, useTaskAgents } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { useIsFocused } from "expo-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking, TextInput } from "react-native";
import { Button, GroupedFooter, GroupedHeader, GroupedList, GroupedRow } from "@/ui";
import { useColors, useMeId, useOrgId } from "../shared/hooks";
import { PrivateIssue } from "./PrivateIssue";
import { TaskAgents } from "./TaskAgents";
export function ProjectTitles({ projectId, initial }: { projectId: string; initial?: ProjectStart }) {
  const orgId = useOrgId();
  const viewer = useMeId();
  const focused = useIsFocused();
  // Keep installation choices, reviewed writes and conflicts local to this viewer and route.
  if (!viewer || !focused) return null;
  return (
    <ProjectSession
      key={JSON.stringify([orgId, viewer, projectId])}
      orgId={orgId}
      projectId={projectId}
      initial={initial}
    />
  );
}

/** The groups whose choices are places to go (a board to open). */
const LIST_GROUPS = new Set(["pickProject", "privateLive", "privateReadOnly"]);
/** Past this many boards, a filter helps more than it costs. */
const FILTER_FROM = 6;
const MODE_HINT = {
  once: "githubApp.syncTitles.onceHint",
  inbound: "githubApp.syncTitles.inboundHint",
  "two-way": "githubApp.syncTitles.twoWayHint",
} as const;

function ProjectSession({ orgId, projectId, initial }: { orgId: string; projectId: string; initial?: ProjectStart }) {
  const { t, i18n } = useTranslation();
  const sync = useProjectTitles(orgId, projectId, (key) => t(key as "githubApp.pickTask"), initial);
  const agents = useTaskAgents(orgId, projectId, sync.teamState);
  const a = sync.privateActions;
  const c = useColors();
  const [mappingOpen, openMapping] = useState(false);
  const count = (pick: (g: (typeof sync.groups)[number]) => boolean) =>
    sync.groups.filter(pick).reduce((n, g) => n + g.options.length, 0);
  const places = count((g) => LIST_GROUPS.has(g.key));
  const repos = count((g) => g.section === "repos");
  const mapping = sync.groups.filter((g) => g.section === "mapping");
  // The same order as the web: where the board comes from, managing it, repositories, what and how to sync, who sees
  // it, the mapping (folded), the confirmation.
  const steps = (section: ProjectGroupSection) =>
    sync.groups
      .filter((g) => g.section === section)
      .map((g) =>
        // The step that writes: the flow's one primary action, with what it will bring.
        g.section === "confirm" && g.options.length === 1 && g.options[0] ? (
          <GroupedList key={g.id}>
            <GroupedFooter>{g.label}</GroupedFooter>
            <Button
              variant="primary"
              wide
              label={g.options[0].label}
              disabled={sync.busy}
              onPress={g.options[0].pick}
            />
          </GroupedList>
        ) : g.options.length ? (
          <GroupedList key={g.id}>
            <GroupedHeader>{g.label}</GroupedHeader>
            {g.options.map((o) => (
              <GroupedRow
                key={o.id}
                label={o.label}
                labelLines={0}
                checked={o.checked}
                disabled={sync.busy}
                onPress={o.pick}
              />
            ))}
            {g.editor && (
              <TextInput
                accessibilityLabel={g.editor.label}
                value={g.editor.value}
                onChangeText={g.editor.change}
                editable={!sync.busy}
                maxLength={50_000}
                multiline
                textAlignVertical="top"
                style={{ minHeight: 150, maxHeight: 300, padding: 12, color: c.ink }}
              />
            )}
          </GroupedList>
        ) : (
          <GroupedFooter key={g.id}>{g.label}</GroupedFooter>
        ),
      );
  // One filter, over the long list on screen: the boards to pick from, then the repositories of the one picked.
  const filter = (shown: number) =>
    sync.searchable &&
    (shown > FILTER_FROM || !!sync.filter) && (
      <TextInput
        accessibilityLabel={t("githubApp.findProject")}
        placeholder={t("githubApp.findProject")}
        placeholderTextColor={c.muted}
        style={{ color: c.ink, padding: 12 }}
        value={sync.filter}
        onChangeText={sync.search}
      />
    );
  return (
    <>
      <GroupedHeader>{t("githubApp.syncTitles.heading")}</GroupedHeader>
      {!sync.connected && <GroupedFooter>{t("githubApp.syncTitles.hint")}</GroupedFooter>}
      {sync.chosen && (
        <GroupedList>
          <GroupedHeader>{t("githubApp.chosenProject")}</GroupedHeader>
          <GroupedRow label={sync.chosen} labelLines={0} />
        </GroupedList>
      )}
      {!sync.chosen && filter(places)}
      {steps("source")}
      {sync.loading && <GroupedFooter>{t("common.loading")}</GroupedFooter>}
      {steps("manage")}
      {agents ? <TaskAgents editor={agents} /> : null}
      {repos > 0 && filter(repos)}
      {steps("repos")}
      {sync.scopeControls && (
        <>
          <GroupedHeader>{t("githubApp.range.heading")}</GroupedHeader>
          <GroupedList>
            {sync.scopeControls.options.map((o) => (
              <GroupedRow
                key={o.value}
                label={o.label}
                checked={o.checked}
                labelLines={0}
                disabled={sync.busy}
                onPress={o.pick}
              />
            ))}
          </GroupedList>
          {sync.scopeControls.inputs.map((f) => (
            <TextInput
              key={f.field}
              accessibilityLabel={f.label}
              placeholder={f.label}
              placeholderTextColor={c.muted}
              style={{ color: c.ink, padding: 12 }}
              value={f.value}
              editable={!sync.busy}
              onChangeText={f.change}
            />
          ))}
          <GroupedRow
            label={t("githubApp.range.preview")}
            disabled={sync.busy || !sync.scopeControls.enabled || sync.scopeControls.counting}
            onPress={sync.scopeControls.preview}
          />
          <GroupedFooter>{sync.scopeControls.summary ?? t("githubApp.range.hint")}</GroupedFooter>
        </>
      )}
      {sync.picking && !sync.privateMode && (
        <GroupedList>
          <GroupedHeader>{t("githubApp.syncTitles.modeHeading")}</GroupedHeader>
          {(["once", "inbound", "two-way"] as const).map((m) => (
            <GroupedRow
              key={m}
              label={t(`githubApp.syncTitles.${m}`)}
              sub={t(MODE_HINT[m])}
              checked={m === sync.mode}
              disabled={sync.busy}
              onPress={() => sync.choose(m)}
            />
          ))}
        </GroupedList>
      )}
      {steps("access")}
      {mapping.length > 0 && (
        <GroupedList>
          <GroupedRow
            label={t("githubApp.mappingHeading")}
            checked={mappingOpen}
            onPress={() => openMapping(!mappingOpen)}
          />
        </GroupedList>
      )}
      {mappingOpen && steps("mapping")}
      {steps("confirm")}
      {sync.writeFailed && <GroupedFooter>{t("githubApp.privateTitleFailed")}</GroupedFooter>}
      {a.outcome !== undefined && (
        <GroupedFooter>{t(a.outcome ? "githubApp.privateDone" : "githubApp.privateFailed")}</GroupedFooter>
      )}
      {a.canCreate && !sync.editor && !a.itemId && (
        <GroupedList>
          {a.active ? (
            <PrivateIssue actions={a} />
          ) : (
            <GroupedRow label={t("githubApp.private_create")} onPress={() => a.open()} />
          )}
        </GroupedList>
      )}
      {sync.liveItems.map((item) => (
        <GroupedList key={item.id}>
          <GroupedRow
            label={item.title}
            labelLines={0}
            value={[item.repository, item.status].filter(Boolean).join(" · ")}
            onPress={() => void Linking.openURL(item.url)}
          />
          {a.itemId === item.id ? (
            <PrivateIssue actions={a} />
          ) : !a.active && !sync.editor && a.canRead(item) ? (
            <GroupedRow label={t("githubApp.privateDetails")} onPress={() => a.open(item)} />
          ) : null}
          {sync.editor?.id === item.id ? (
            <>
              {sync.editor.review ? (
                <GroupedFooter>
                  {t("githubApp.confirmPrivateTitle", { url: item.url, title: sync.editor.title })}
                </GroupedFooter>
              ) : (
                <TextInput
                  accessibilityLabel={t("githubApp.privateTitle")}
                  placeholder={t("githubApp.privateTitle")}
                  placeholderTextColor={c.muted}
                  autoComplete="off"
                  autoCorrect={false}
                  maxLength={256}
                  style={{ color: c.ink, padding: 12 }}
                  value={sync.editor.title}
                  onChangeText={sync.editor.change}
                />
              )}
              <GroupedRow
                disabled={sync.busy || !sync.editor.valid}
                label={t(sync.editor.review ? "githubApp.savePrivateTitle" : "githubApp.reviewPrivateTitle")}
                onPress={sync.editor.submit}
              />
              <GroupedRow disabled={sync.busy} label={t("common.cancel")} onPress={sync.editor.cancel} />
            </>
          ) : sync.canEdit && item.editable && !sync.editor ? (
            <GroupedRow
              disabled={sync.busy}
              label={t("githubApp.editPrivateTitle")}
              onPress={() => sync.beginEdit(item)}
            />
          ) : null}
        </GroupedList>
      ))}
      {sync.moreItems && (
        <GroupedList>
          <GroupedRow label={t("githubApp.moreIssues")} disabled={sync.busy} onPress={sync.moreItems} />
        </GroupedList>
      )}
      {sync.titles && <GroupedFooter>{sync.titles.join("\n")}</GroupedFooter>}
      {sync.result && <GroupedFooter>{t("githubApp.syncTitles.result", sync.result)}</GroupedFooter>}
      {sync.failed && (
        <GroupedFooter>
          {sync.reason
            ? errorText(t, sync.reason, i18n.language)
            : t(
                sync.elsewhere
                  ? "githubApp.connectedElsewhere"
                  : sync.stale
                    ? "githubApp.preview_stale"
                    : "githubApp.syncTitles.failed",
              )}
        </GroupedFooter>
      )}
      {!sync.privateMode && (sync.picking || sync.configured || sync.titles || sync.result) && (
        <GroupedList>
          {sync.titles && sync.mode === "two-way" && (
            <GroupedRow
              label={t("githubApp.syncTitles.consent")}
              labelLines={0}
              checked={sync.consent}
              disabled={sync.busy}
              onPress={() => sync.allow(!sync.consent)}
            />
          )}
          <GroupedRow
            disabled={sync.busy || !sync.ready}
            label={t(
              sync.titles
                ? "githubApp.syncTitles.apply"
                : sync.result?.next
                  ? "githubApp.syncTitles.next"
                  : "githubApp.syncTitles.preview",
            )}
            onPress={sync.submit}
          />
        </GroupedList>
      )}
    </>
  );
}
