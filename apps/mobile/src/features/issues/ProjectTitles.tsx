import { useProjectTitles } from "@agenteschat/client";
import { useTranslation } from "react-i18next";
import { Linking, TextInput } from "react-native";
import { GroupedFooter, GroupedHeader, GroupedList, GroupedRow } from "@/ui";
import { useColors, useOrgId } from "../shared/hooks";
export function ProjectTitles({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const sync = useProjectTitles(useOrgId(), projectId, (key) => t(key as "githubApp.pickTask"));
  const c = useColors();
  return (
    <>
      <GroupedHeader>{t("githubApp.syncTitles.heading")}</GroupedHeader>
      <GroupedFooter>{t("githubApp.syncTitles.hint")}</GroupedFooter>
      {sync.searchable && (
        <TextInput
          accessibilityLabel={t("githubApp.findProject")}
          placeholder={t("githubApp.findProject")}
          placeholderTextColor={c.muted}
          style={{ color: c.ink, padding: 12 }}
          value={sync.filter}
          onChangeText={sync.search}
        />
      )}
      {sync.groups.map((g) => (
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
        </GroupedList>
      ))}
      {sync.liveItems.map((item) => (
        <GroupedRow
          key={item.id}
          label={item.title}
          value={[item.repository, item.status].filter(Boolean).join(" · ")}
          onPress={() => void Linking.openURL(item.url)}
        />
      ))}
      {!sync.privateMode && !sync.configured && (
        <GroupedList>
          {(["once", "inbound", "two-way"] as const).map((m) => (
            <GroupedRow
              key={m}
              label={t(`githubApp.syncTitles.${m}`)}
              checked={m === sync.mode}
              disabled={sync.busy}
              onPress={() => sync.choose(m)}
            />
          ))}
        </GroupedList>
      )}
      {sync.titles && <GroupedFooter>{sync.titles.join("\n")}</GroupedFooter>}
      {sync.result && <GroupedFooter>{t("githubApp.syncTitles.result", sync.result)}</GroupedFooter>}
      {sync.failed && <GroupedFooter>{t("githubApp.syncTitles.failed")}</GroupedFooter>}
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
    </>
  );
}
