import {
  keyedControls,
  type SourceAction,
  type SourceChoice,
  type SourceControl,
  type SourceState,
  useConfigurationEditor,
} from "@agenteschat/client/lib/configuration-editor";
import { sourceText } from "@agenteschat/client/lib/configuration-words";
import { errorText } from "@agenteschat/client/lib/errors";
import {
  Button,
  Card,
  Checkbox,
  Chip,
  Dialog,
  DialogBody,
  DialogFooter,
  DialogSections,
  Diff,
  Disclosure,
  diffLines,
  EmptyState,
  Field,
  Icon,
  type IconName,
  Input,
  Locked,
  Notice,
  Refreshing,
  SearchField,
  Section,
  Segmented,
  Select,
  SettingNote,
  SettingRow,
  SettingRows,
  Textarea,
} from "@agenteschat/ui";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { copyText } from "@/lib/context-menu";
import { oauthReturnPath } from "@/lib/desktop";
import { navigateAway } from "@/lib/navigate";
import { useToast } from "@/lib/toast";
import "./configuration.css";

const PAGE_ICONS = {
  overview: "info",
  resources: "layers",
  agents: "agent",
  history: "clock",
  settings: "settings",
} as const satisfies Record<string, IconName>;

function State({ state }: { state: SourceState }) {
  return (
    <Chip
      size="sm"
      icon={state.icon}
      tone={state.tone === "danger" ? "waiting" : state.tone}
      className={state.tone === "danger" ? "cfg-state--danger" : undefined}
    >
      {state.label}
    </Chip>
  );
}

function Action({ action, small = false }: { action: SourceAction; small?: boolean }) {
  return (
    <Button
      size={small ? "sm" : undefined}
      variant={action.danger ? "danger" : action.primary ? "primary" : "default"}
      loading={action.loading}
      disabled={action.disabled}
      onClick={action.press}
    >
      {action.label}
    </Button>
  );
}

function Choice({ choice }: { choice: SourceChoice }) {
  const options = choice.options.map((o) => ({ value: o.key, label: o.label }));
  return choice.compact ? (
    <Field label={choice.label} group>
      <Segmented label={choice.label} options={options} value={choice.value} onValueChange={choice.change} />
    </Field>
  ) : (
    <Field label={choice.label}>
      <Select options={options} value={choice.value} onValueChange={choice.change} />
    </Field>
  );
}

/** `submit`: what Return does in a one-line field, the page's main action. */
function Control({ row, submit }: { row: SourceControl; submit?: () => void }) {
  const { t } = useTranslation();
  const id = useId();
  switch (row.type) {
    case "action":
      return row.hint ? (
        <SettingNote icon="info" action={<Action action={row} />}>
          {row.hint}
        </SettingNote>
      ) : (
        <Action action={row} />
      );
    case "open":
      return (
        <SettingRow
          title={row.label}
          sub={row.hint}
          lead={row.agentId ? <AgentAvatar id={row.agentId} name={row.label} size="xs" /> : undefined}
          value={
            row.state || row.value ? (
              <span className="cfg-end">
                {row.value}
                {row.state && <State state={row.state} />}
              </span>
            ) : undefined
          }
          onOpen={row.press}
        />
      );
    case "entry":
      return (
        <SettingRow title={row.label} sub={row.hint}>
          {row.state && <State state={row.state} />}
          {row.action && <Action action={row.action} small />}
        </SettingRow>
      );
    case "facts":
      return (
        <dl className="cfg-facts" aria-label={row.label}>
          {row.facts.map((fact) => (
            <div key={fact.label}>
              <dt>{fact.label}</dt>
              <dd>{fact.state ? <State state={fact.state} /> : fact.value}</dd>
            </div>
          ))}
        </dl>
      );
    case "copy":
      return (
        <div className="cfg-block">
          <span className="cfg-label" id={id}>
            {row.label}
          </span>
          <div className="cfg-copy">
            <code dir="ltr" translate="no" data-private={row.secret || undefined}>
              {row.value}
            </code>
            <Button
              size="sm"
              variant="ghost"
              icon={row.copied ? "check" : "copy"}
              aria-describedby={id}
              aria-live="polite"
              onClick={row.press}
            >
              {t(row.copied ? "common.copied" : "common.copy")}
            </Button>
          </div>
        </div>
      );
    case "note":
      return row.tone || row.action ? (
        <Notice
          role="note"
          tone={row.tone}
          icon={row.tone ? "alert" : "info"}
          action={row.action && <Action action={row.action} small />}
        >
          {row.label}
        </Notice>
      ) : (
        <p className="cfg-note">{row.label}</p>
      );
    case "empty":
      return (
        <EmptyState size="panel" title={row.label} actions={row.action && <Action action={row.action} />}>
          {row.hint}
        </EmptyState>
      );
    case "code": {
      const text = (
        <pre className="cfg-code" dir="ltr" translate="no">
          {row.value}
        </pre>
      );
      return row.folded ? (
        <Disclosure summary={row.label}>{text}</Disclosure>
      ) : (
        <div className="cfg-block">
          <span className="cfg-label">{row.label}</span>
          {text}
        </div>
      );
    }
    case "diff":
      return (
        <div className="skill-diff">
          <span className="cfg-label">{row.label}</span>
          <Diff
            code
            lines={diffLines(row.before, row.after)}
            addedLabel={row.added}
            removedLabel={row.removed}
            aria-label={row.label}
          />
        </div>
      );
    case "check":
      return (
        <SettingRow title={row.label} htmlFor={id} sub={row.hint}>
          <Checkbox id={id} checked={row.value} onCheckedChange={row.change} />
        </SettingRow>
      );
    case "field":
      return (
        <Field label={row.label} example={row.hint} error={row.error}>
          {row.multiline ? (
            <Textarea
              rows={16}
              className="cfg-editor"
              value={row.value}
              onChange={(e) => row.change(e.target.value)}
              spellCheck={false}
            />
          ) : (
            <Input
              autoComplete="off"
              inputMode={row.numeric ? "numeric" : undefined}
              value={row.value}
              onChange={(e) => row.change(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) submit?.();
              }}
            />
          )}
        </Field>
      );
    case "filter":
      return (
        <div className="cfg-filters">
          <div>
            <SearchField
              size="sm"
              aria-label={row.label}
              placeholder={row.label}
              value={row.value}
              onChange={(e) => row.change(e.target.value)}
              onClear={() => row.change("")}
              clearLabel={t("filters.clearSearch")}
            />
          </div>
          {row.choices.map((choice) => (
            <div key={choice.label}>
              <Select
                size="sm"
                wrap
                aria-label={choice.label}
                options={choice.options.map((o) => ({ value: o.key, label: o.label }))}
                value={choice.value}
                renderValue={(option) => (
                  <span>
                    {choice.label} · {option.label}
                  </span>
                )}
                onValueChange={choice.change}
              />
            </div>
          ))}
        </div>
      );
    case "choose":
      return <Choice choice={row} />;
  }
}

type Keyed = { key: string; item: SourceControl };
const listed = (row: SourceControl) => row.type === "open" || row.type === "entry" || row.type === "check";
const pressed = (row: SourceControl) => row.type === "action" && !row.hint;

/** Rows that follow each other are one list, and buttons one line. */
function Rows({ rows, submit }: { rows: SourceControl[]; submit?: () => void }) {
  const runs: { as: "list" | "line" | "one"; rows: Keyed[] }[] = [];
  for (const row of keyedControls(rows)) {
    const as = listed(row.item) ? "list" : pressed(row.item) ? "line" : "one";
    const last = runs.at(-1);
    if (last && as !== "one" && last.as === as) last.rows.push(row);
    else runs.push({ as, rows: [row] });
  }
  return runs.map((run) => {
    const key = run.rows[0]?.key;
    const controls = run.rows.map((row) => <Control key={row.key} row={row.item} submit={submit} />);
    if (run.as === "list")
      return (
        <Card as="div" key={key}>
          <SettingRows>{controls}</SettingRows>
        </Card>
      );
    return run.as === "line" ? (
      <div className="cfg-line" key={key}>
        {controls}
      </div>
    ) : (
      controls
    );
  });
}

export default function ConfigurationDialog({ agentId, onClose }: { agentId?: string; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const label = sourceText(i18n.language);
  const m = useConfigurationEditor({
    orgId: org.id,
    agentId,
    language: i18n.language,
    advanced: true,
    error: (e) => errorText(t, e),
    say: (text) => toast.show(text),
    copy: (value) =>
      new Promise<void>((resolve, reject) => {
        void copyText(value, resolve, () => reject(new Error()));
      }),
    client: oauthReturnPath("/").startsWith("desktop:") ? "desktop" : "web",
    open: async (url) => {
      navigateAway(url);
      return "leaving";
    },
  });
  const content = useRef<HTMLDivElement>(null);
  const { at } = m;
  // Every page starts at its top, whatever the one before it was scrolled to.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `at` is the page
  useEffect(() => {
    content.current?.closest("[data-scrollfade]")?.scrollTo?.({ top: 0 });
  }, [at]);
  const main = m.footer?.actions.find((a) => a.primary);
  const submit = main && !main.disabled && !m.busy ? main.press : undefined;
  let body: ReactNode;
  if (m.failed) body = <ErrorState message={m.failed.text} onRetry={m.failed.retry} />;
  else if (m.loading) body = <LoadingList count={4} avatar={false} />;
  else
    body = (
      <Refreshing busy={m.refreshing} label={t("common.loading")}>
        <Locked when={m.locked}>
          <div className="cfg-view">
            {keyedControls(m.groups).map(({ key, item: g }) =>
              g.end !== undefined ? (
                <Section key={key}>
                  <Disclosure summary={g.title} end={g.end || undefined}>
                    <div className="cfg-rows">
                      <Rows rows={g.rows} submit={submit} />
                    </div>
                  </Disclosure>
                </Section>
              ) : (
                <Section key={key} title={g.title || undefined}>
                  <div className="cfg-rows">
                    {g.hint && <p className="cfg-note">{g.hint}</p>}
                    <Rows rows={g.rows} submit={submit} />
                  </div>
                </Section>
              ),
            )}
          </div>
        </Locked>
      </Refreshing>
    );
  const page = (
    <div ref={content} className="cfg-page">
      {m.under && <h3 className="cfg-heading">{m.heading}</h3>}
      {body}
    </div>
  );
  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) m.leave(onClose);
        }}
        title={
          m.inside
            ? (m.source ?? t("skills.configurationSources"))
            : m.back
              ? m.heading
              : t("skills.configurationSources")
        }
        sectionTitle={m.inside ? m.heading : undefined}
        description={m.description}
        closeLabel={t("common.close")}
        closeDisabled={m.busy}
        className={m.inside ? "cfg-source" : undefined}
        size={m.inside ? "lg" : "md"}
        leading={
          m.back && (
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon="chevronLeft"
              aria-label={t("common.back")}
              disabled={m.busy}
              onClick={m.back.press}
            />
          )
        }
        actions={
          <>
            {m.refresh && (
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                icon="refresh"
                aria-label={label("refresh")}
                loading={m.refreshing}
                disabled={m.busy || m.loading}
                onClick={m.refresh}
              />
            )}
            {m.add && (
              <Button size="sm" icon="plus" onClick={m.add.press}>
                {m.add.label}
              </Button>
            )}
          </>
        }
      >
        {m.inside ? (
          <DialogSections
            label={t("skills.configurationSources")}
            sections={m.tabs.map((tab) => ({
              value: tab.key,
              label: tab.label,
              icon: <Icon name={PAGE_ICONS[tab.key]} size={16} />,
            }))}
            value={m.tabs.find((tab) => tab.current)?.key ?? "overview"}
            onValueChange={(key) => m.tabs.find((tab) => tab.key === key)?.select()}
          >
            {page}
          </DialogSections>
        ) : (
          <DialogBody>{page}</DialogBody>
        )}
        {(m.footer || m.problem || m.notice) && (
          <DialogFooter note={m.footer?.note} className="cfg-foot">
            {(m.problem || m.notice) && (
              <div className="cfg-messages">
                {m.problem && (
                  <Notice
                    tone="danger"
                    icon="alert"
                    action={m.problem.action && <Action action={m.problem.action} small />}
                  >
                    {m.problem.text}
                  </Notice>
                )}
                {m.notice && <Notice icon="info">{m.notice}</Notice>}
              </div>
            )}
            {m.footer?.actions.map((action) => (
              <Action key={action.label} action={action} />
            ))}
          </DialogFooter>
        )}
      </Dialog>
      {m.alert && (
        <Dialog
          open
          size="sm"
          onOpenChange={(open) => {
            if (!open) m.cancel();
          }}
          title={m.alert.title}
          description={m.alert.message}
          closeLabel={t("common.close")}
          closeDisabled={m.busy}
        >
          {m.alert.detail && (
            <DialogBody>
              <pre className="cfg-code" dir="ltr" translate="no">
                {m.alert.detail}
              </pre>
            </DialogBody>
          )}
          <DialogFooter>
            <Button disabled={m.busy} onClick={m.cancel}>
              {m.alert.cancel}
            </Button>
            <Button variant={m.alert.danger ? "danger" : "primary"} loading={m.busy} onClick={m.alert.run}>
              {m.alert.action}
            </Button>
          </DialogFooter>
        </Dialog>
      )}
    </>
  );
}
