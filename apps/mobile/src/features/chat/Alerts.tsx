import {
  ALERT_SEVERITIES,
  ALERT_TABS,
  type AlertRow,
  type Alerts,
  alertStatus,
  severityTone,
  useAlertRulesDraft,
  useAlerts,
} from "@agenteschat/client/lib/alerts";
import { errorText } from "@agenteschat/client/lib/errors";
import { safeLink } from "@agenteschat/client/lib/forum";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking, ScrollView, StyleSheet, View } from "react-native";
import { Button, EmptyState, GroupedList, GroupedRow, IconButton, Locked, Segmented, SkeletonList, Text } from "@/ui";
import { router } from "@/ui/navigation";
import { chatHref } from "../links/logic";
import { chooseAction } from "../settings/parts";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useErrorToast, useOrgId } from "../shared/hooks";
import { alertTime } from "./alert-time";
import { Controls, PostOptions } from "./Forum";

/** "Alert rules" (ADR 0308): push and agent rules, for the channel's managers. */
function Rules({ alerts, close }: { alerts: Alerts; close: () => void }) {
  const { t } = useTranslation();
  const c = useColors();
  const draft = useAlertRulesDraft(t, useOrgId(), alerts.f, alerts, close);
  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page}>
      <Text variant="title">{t("alerts.settings")}</Text>
      <Locked when={alerts.save.isPending} style={styles.stack}>
        <Controls items={[draft.autoResolveInfo]} />
        <Text tone="muted">{t("alerts.autoResolveInfoHint")}</Text>
        <Controls items={[draft.agentRules]} />
        <Text tone="muted">{t("alerts.agentRulesHint")}</Text>
        <Text tone="muted">{t("alerts.rulesHint")}</Text>
        {draft.items.map((item) => (
          <View key={item.id} style={[styles.card, { backgroundColor: c.sunken }]}>
            <Text variant="cardTitle">{item.name.trim() || t("alerts.rule")}</Text>
            {item.error && <Text tone="danger">{item.error}</Text>}
            <Controls items={item.rows} />
            <View style={styles.row}>
              <Controls items={item.conditions} />
            </View>
            <View style={styles.row}>
              <Controls items={item.action} />
            </View>
            <View style={styles.row}>
              {item.moveUp && <Button size="sm" variant="text" label={t("alerts.moveUp")} onPress={item.moveUp} />}
              <Button size="sm" variant="text" label={t("alerts.remove")} onPress={item.remove} />
            </View>
          </View>
        ))}
        <Button variant="secondary" label={t("alerts.addRule")} disabled={draft.full} onPress={draft.addRule} />
      </Locked>
      {alerts.save.error && <Text tone="danger">{errorText(t, alerts.save.error)}</Text>}
      <Button
        variant="primary"
        label={t("common.save")}
        loading={alerts.save.isPending}
        disabled={!draft.valid}
        onPress={draft.submit}
      />
      <Button variant="text" label={t("common.cancel")} onPress={close} />
    </ScrollView>
  );
}

function Detail({ row, alerts, channel }: { row: AlertRow; alerts: Alerts; channel: string }) {
  const { t, i18n } = useTranslation();
  const failed = useErrorToast();
  const url = safeLink(row.a.externalUrl ?? row.p.externalUrl);
  const agent = row.a.agentId ? alerts.f.roster.find((x) => x.id === row.a.agentId) : undefined;
  return (
    <View style={styles.stack}>
      <Text selectable>{row.m.body}</Text>
      {agent && <Text tone="muted">{t("alerts.assigned", { name: agent.name })}</Text>}
      <View style={styles.row}>
        {url && (
          <Button
            variant="text"
            size="sm"
            wrap
            label={t("alerts.external")}
            onPress={() => void Linking.openURL(url).catch(failed)}
          />
        )}
        <Button
          variant="secondary"
          size="sm"
          wrap
          label={t("alerts.comments", { n: row.m.replies?.count ?? 0 })}
          onPress={() => router.push(chatHref(channel, row.m.id))}
        />
      </View>
      {row.a.history.length > 0 && (
        <GroupedList>
          {row.a.history.map((h) => (
            <GroupedRow
              key={`${h.at}-${h.event}`}
              label={t(`alerts.event.${h.event}`)}
              value={new Date(h.at).toLocaleString(i18n.language)}
            />
          ))}
        </GroupedList>
      )}
    </View>
  );
}

/** An alerts channel (ADR 0308): compact rows, the newest activity first, triaged like forum posts. */
export function AlertsView({ channel }: { channel: string }) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const alerts = useAlerts(useOrgId(), channel);
  const { f, filters, setFilters } = alerts;
  const [expanded, setExpanded] = useState("");
  const [options, setOptions] = useState("");
  const [rules, setRules] = useState(false);
  if (f.list.isError || alerts.settings.isError)
    return (
      <LoadFailed
        onRetry={() => {
          void f.list.refetch();
          void alerts.settings.refetch();
        }}
      />
    );
  if (f.list.isPending || alerts.settings.isPending) return <SkeletonList rows={4} />;
  if (rules) return <Rules alerts={alerts} close={() => setRules(false)} />;
  const chosen = alerts.rows.find((r) => r.m.id === options);
  const pick = (label: string, items: { value: string; label: string }[], change: (value: string) => void) =>
    chooseAction(
      label,
      items.map((o) => ({ label: o.label, onPress: () => change(o.value) })),
      t("common.cancel"),
    );
  const sources = [{ value: "", label: t("alerts.anySource") }, ...alerts.sources.map((s) => ({ value: s, label: s }))];
  const severities = [
    { value: "", label: t("alerts.anySeverity") },
    ...ALERT_SEVERITIES.map((s) => ({ value: s, label: t(`alerts.severities.${s}`) })),
  ];
  return (
    <>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page}>
        <Segmented
          wide
          size="page"
          value={filters.tab}
          onChange={(tab) => setFilters({ ...filters, tab: tab as (typeof ALERT_TABS)[number] })}
          items={ALERT_TABS.map((key) => ({ key, label: `${t(`alerts.tabs.${key}`)} (${alerts.counts[key]})` }))}
        />
        <View style={styles.row}>
          <Button
            variant="secondary"
            size="sm"
            wrap
            label={`${t("alerts.source")} · ${sources.find((s) => s.value === filters.source)?.label}`}
            onPress={() => pick(t("alerts.source"), sources, (source) => setFilters({ ...filters, source }))}
          />
          <Button
            variant="secondary"
            size="sm"
            wrap
            label={`${t("alerts.severity")} · ${severities.find((s) => s.value === filters.severity)?.label}`}
            onPress={() =>
              pick(t("alerts.severity"), severities, (severity) =>
                setFilters({ ...filters, severity: severity as (typeof ALERT_SEVERITIES)[number] | "" }),
              )
            }
          />
          {alerts.settings.data.canManage && (
            <Button
              variant="text"
              size="sm"
              label={t("alerts.settings")}
              onPress={() => {
                alerts.save.reset();
                setRules(true);
              }}
            />
          )}
        </View>
        {alerts.save.isSuccess && (
          <Text tone="ok" accessibilityLiveRegion="polite">
            {t("alerts.saved")}
          </Text>
        )}
        {!alerts.rows.length && <EmptyState title={t("alerts.empty")} size="inline" />}
        {alerts.rows.map((row) => {
          const { m, p, a, unread } = row;
          const tone = c[severityTone(a.severity)];
          const status = alertStatus(row);
          const shown = expanded === m.id;
          return (
            <View key={m.id} style={[styles.card, styles.alert, { backgroundColor: c.sunken, borderLeftColor: tone }]}>
              <View style={styles.head}>
                <View style={[styles.row, styles.grow]}>
                  <Text variant="label" style={{ color: tone }}>
                    {t(`alerts.severities.${a.severity}`)}
                  </Text>
                  {a.source && <Text variant="label">{a.source}</Text>}
                  {a.count > 1 && <Text variant="label">{t("alerts.count", { n: a.count })}</Text>}
                  <Text variant="label">{t(`alerts.status.${status}`)}</Text>
                </View>
                <IconButton
                  icon="more"
                  label={t("alerts.manage")}
                  onPress={() => {
                    f.patch.reset();
                    setOptions(m.id);
                  }}
                />
              </View>
              <GroupedList>
                <GroupedRow
                  label={p.title}
                  sub={alertTime(t, i18n.language, a.lastAt)}
                  chevron
                  onPress={() => setExpanded(shown ? "" : m.id)}
                />
              </GroupedList>
              {unread && <Text tone="muted">{t("forum.unread")}</Text>}
              {shown && <Detail row={row} alerts={alerts} channel={channel} />}
            </View>
          );
        })}
        {f.list.hasNextPage && (
          <Button
            variant="secondary"
            loading={f.list.isFetchingNextPage}
            label={t("alerts.more")}
            onPress={() => void f.list.fetchNextPage()}
          />
        )}
      </ScrollView>
      {chosen && <PostOptions key={chosen.m.id} post={chosen} f={f} close={() => setOptions("")} />}
    </>
  );
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12, paddingBottom: 32 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  grow: { flex: 1 },
  card: { gap: 8, padding: 12, borderRadius: 16 },
  alert: { borderLeftWidth: 4 },
  stack: { gap: 12 },
});
