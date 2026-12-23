import {
  ALERT_SEVERITIES,
  ALERT_TABS,
  type AlertRow,
  type Alerts,
  alertStatus,
  relativeTime,
  severityTone,
  useAlertRulesDraft,
  useAlerts,
} from "@agenteschat/client/lib/alerts";
import { errorText } from "@agenteschat/client/lib/errors";
import { safeLink } from "@agenteschat/client/lib/forum";
import { postSections } from "@agenteschat/client/lib/post-display";
import { useTriage } from "@agenteschat/client/lib/triage";
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  EmptyState,
  Icon,
  Locked,
  MoreMenu,
  Section,
  Segmented,
  Select,
  SettingRow,
  Switch,
  Toolbar,
} from "@agenteschat/ui";
import type { TFunction } from "i18next";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTimeWords } from "@/hooks/useAgo";
import { onAlertRules, takeAlertRules } from "@/lib/channel-details";
import { Controls, Details, SettingsFold } from "./Forum";
import { ErrorState, LoadingList } from "./Loading";
import { PickRow, QuickActions, TriageBar } from "./Triage";
import "./forum.css";
import "./alerts.css";

/** "Alert rules" (ADR 0308): push and agent rules, for the channel's managers. */
function Rules({ org, alerts, close }: { org: string; alerts: Alerts; close: () => void }) {
  const { t } = useTranslation();
  const draft = useAlertRulesDraft(t, org, alerts.f, alerts, close);
  const agentRules = draft.agentRules;
  return (
    <Dialog open size="md" title={t("alerts.settings")} onOpenChange={(v) => !v && close()}>
      <DialogBody>
        <Locked when={alerts.save.isPending}>
          <div className="forum-stack forum-settings">
            {draft.autoResolveInfo.kind === "action" && (
              <SettingRow title={draft.autoResolveInfo.label} hint={t("alerts.autoResolveInfoHint")}>
                <Switch
                  checked={draft.autoResolveInfo.active}
                  onCheckedChange={draft.autoResolveInfo.run}
                  aria-label={draft.autoResolveInfo.label}
                />
              </SettingRow>
            )}
            {agentRules.kind === "action" && (
              <SettingRow title={agentRules.label} hint={t("alerts.agentRulesHint")}>
                <Switch checked={agentRules.active} onCheckedChange={agentRules.run} aria-label={agentRules.label} />
              </SettingRow>
            )}
            <Section
              title={t("alerts.settings")}
              action={
                <Button size="sm" wrap icon="plus" disabled={draft.full} onClick={draft.addRule}>
                  {t("alerts.addRule")}
                </Button>
              }
            >
              <span className="forum-note">{t("alerts.rulesHint")}</span>
              {draft.items.map((item) => (
                <SettingsFold
                  key={item.id}
                  className="forum-fold"
                  defaultOpen={!item.name || !!item.error}
                  face={<Icon name="bell" />}
                  summary={item.name.trim() || t("alerts.rule")}
                >
                  <div className="forum-stack">
                    <div className="forum-edit-row">
                      <Controls items={item.rows} />
                    </div>
                    <div className="forum-row alerts-choices">
                      <Controls items={item.conditions} />
                    </div>
                    <div className="forum-row alerts-choices">
                      <Controls items={item.action} />
                    </div>
                    <div className="forum-row">
                      {item.moveUp && (
                        <Button size="sm" variant="ghost" icon="arrowUp" onClick={item.moveUp}>
                          {t("alerts.moveUp")}
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" icon="trash" onClick={item.remove}>
                        {t("alerts.remove")}
                      </Button>
                    </div>
                  </div>
                </SettingsFold>
              ))}
            </Section>
          </div>
        </Locked>
      </DialogBody>
      <DialogFooter
        note={
          alerts.save.error ? (
            <span className="forum-high" role="alert">
              {errorText(t, alerts.save.error)}
            </span>
          ) : draft.error ? (
            <span role="status" className="forum-note">
              {draft.error}
            </span>
          ) : null
        }
      >
        <Button onClick={close}>{t("common.cancel")}</Button>
        <Button variant="primary" loading={alerts.save.isPending} disabled={!draft.valid} onClick={draft.submit}>
          {t("common.save")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/** An alert's detail under its row: its content, where it came from, its history. Its comments open beside. */
function Detail({ row, alerts, open }: { row: AlertRow; alerts: Alerts; open: (id: string) => void }) {
  const { t, i18n } = useTranslation();
  const sections = postSections(row.m);
  const url = safeLink(row.a.externalUrl ?? row.p.externalUrl);
  const agent = row.a.agentId ? alerts.f.roster.find((x) => x.id === row.a.agentId) : undefined;
  return (
    <div className="forum-stack alerts-detail">
      <div className="alerts-content" dir="auto">
        {sections.length
          ? sections.map(({ key, label, text }) => (
              <div className="alerts-section" key={key}>
                {label && <strong>{label}</strong>}
                <div>{text}</div>
              </div>
            ))
          : row.m.body}
      </div>
      <div className="forum-row">
        {url && (
          <Button asChild variant="quiet" size="sm">
            <a href={url} target="_blank" rel="noopener noreferrer">
              <Icon name="external" size={14} />
              {t("alerts.external")}
            </a>
          </Button>
        )}
        <Button size="sm" variant="quiet" icon="thread" onClick={() => open(row.m.id)}>
          {t("alerts.comments", { n: row.m.replies?.count ?? 0 })}
        </Button>
        {agent && <span>{t("alerts.assigned", { name: agent.name })}</span>}
      </div>
      {row.a.history.length > 0 && (
        <section className="forum-stack alerts-history" aria-label={t("alerts.history")}>
          <strong>{t("alerts.history")}</strong>
          <ol>
            {row.a.history.map((h) => (
              <li key={`${h.at}-${h.event}`}>
                <time dateTime={h.at}>{new Date(h.at).toLocaleString(i18n.language)}</time>{" "}
                {t(`alerts.event.${h.event}`)}
                {h.count > 1 && ` ${t("alerts.count", { n: h.count })}`}
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

const agoOf = (_t: TFunction, locale: string, iso: string, now: Date) => relativeTime(iso, locale, now.getTime());

/** An alerts channel (ADR 0308): compact rows, the newest activity first, triaged like forum posts. */
export function AlertsView({
  org,
  channel,
  open,
  selected,
}: {
  org: string;
  channel: string;
  open: (id: string) => void;
  selected?: string;
}) {
  const { t, i18n } = useTranslation();
  const ago = useTimeWords(agoOf);
  const alerts = useAlerts(org, channel);
  const { f, filters, setFilters } = alerts;
  const triage = useTriage(t, f, alerts.rows);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [rules, setRules] = useState(false);
  // Settings › Channels' "Alert rules" (ADR 0309): opened once this board shows, for who manages the channel.
  const manages = alerts.settings.data?.canManage === true;
  useEffect(() => {
    if (!manages) return;
    const open = () => {
      if (takeAlertRules(channel)) setRules(true);
    };
    open();
    return onAlertRules(open);
  }, [channel, manages]);
  if (f.list.isError || alerts.settings.isError)
    return (
      <ErrorState
        error={f.list.error ?? alerts.settings.error}
        onRetry={() => {
          void f.list.refetch();
          void alerts.settings.refetch();
        }}
      />
    );
  if (f.list.isPending || alerts.settings.isPending) return <LoadingList />;
  return (
    <div className="forum-stack forum-view alerts-view">
      <Toolbar
        label={t("alerts.board")}
        actions={
          alerts.settings.data.canManage && (
            <Button
              iconOnly
              variant="ghost"
              size="sm"
              icon="settings"
              aria-label={t("alerts.settings")}
              title={t("alerts.settings")}
              onClick={() => {
                alerts.save.reset();
                setRules(true);
              }}
            />
          )
        }
      >
        <Segmented
          size="sm"
          label={t("alerts.board")}
          value={filters.tab}
          onValueChange={(tab) => setFilters({ ...filters, tab })}
          options={ALERT_TABS.map((value) => ({
            value,
            label: t(`alerts.tabs.${value}`),
            count: alerts.counts[value],
          }))}
        />
        <Select
          size="sm"
          aria-label={t("alerts.source")}
          value={filters.source}
          onValueChange={(source) => setFilters({ ...filters, source })}
          options={[
            { value: "", label: t("alerts.anySource") },
            ...alerts.sources.map((s) => ({ value: s, label: s })),
          ]}
        />
        <Select
          size="sm"
          aria-label={t("alerts.severity")}
          value={filters.severity}
          onValueChange={(severity) =>
            setFilters({ ...filters, severity: severity as (typeof ALERT_SEVERITIES)[number] | "" })
          }
          options={[
            { value: "", label: t("alerts.anySeverity") },
            ...ALERT_SEVERITIES.map((s) => ({ value: s, label: t(`alerts.severities.${s}`) })),
          ]}
        />
      </Toolbar>
      {alerts.save.isSuccess && (
        <span className="forum-note" role="status">
          {t("alerts.saved")}
        </span>
      )}
      <TriageBar triage={triage} />
      {!triage.failure && f.patch.error && <p role="alert">{errorText(t, f.patch.error)}</p>}
      {!alerts.rows.length && (
        <EmptyState size="inline" title={t("alerts.empty")}>
          {t("alerts.emptyHint")}
        </EmptyState>
      )}
      <ul className="alerts-list" aria-label={t("alerts.title")}>
        {alerts.rows.map((row) => {
          const { m, p, a, unread } = row;
          const status = alertStatus(row);
          const shown = expanded === m.id;
          return (
            <li
              key={m.id}
              className="alerts-row"
              data-severity={a.severity}
              data-tone={severityTone(a.severity)}
              data-selected={selected === m.id || shown}
              data-unread={unread}
            >
              <div className="alerts-line">
                <PickRow triage={triage} row={row} />
                <span className="alerts-mark" aria-hidden="true" />
                <span className="alerts-sev">{t(`alerts.severities.${a.severity}`)}</span>
                <Button
                  variant="bare"
                  className="alerts-title"
                  aria-expanded={shown}
                  onClick={() => {
                    setExpanded(shown ? null : m.id);
                    if (!shown) open(m.id);
                  }}
                >
                  {p.pinned && <Icon name="pin" size={14} label={t("forum.pinned")} />}
                  {p.title}
                </Button>
                <span className="alerts-facts">
                  {a.source && <span className="forum-tag">{a.source}</span>}
                  {a.count > 1 && <strong className="forum-count">{t("alerts.count", { n: a.count })}</strong>}
                  <time dateTime={a.lastAt} title={new Date(a.lastAt).toLocaleString(i18n.language)}>
                    {ago(a.lastAt)}
                  </time>
                  {status === "event" && <span>{t("alerts.status.event")}</span>}
                  <QuickActions triage={triage} row={row} />
                  <MoreMenu label={t("alerts.manage")}>
                    <Details
                      org={org}
                      post={row}
                      f={f}
                      update={(data) => {
                        if (!f.patch.isPending) f.patch.mutate({ id: m.id, data });
                      }}
                    />
                  </MoreMenu>
                </span>
              </div>
              {shown && <Detail row={row} alerts={alerts} open={open} />}
            </li>
          );
        })}
      </ul>
      {f.list.hasNextPage && (
        <Button loading={f.list.isFetchingNextPage} onClick={() => void f.list.fetchNextPage()}>
          {t("alerts.more")}
        </Button>
      )}
      {rules && <Rules org={org} alerts={alerts} close={() => setRules(false)} />}
    </div>
  );
}
