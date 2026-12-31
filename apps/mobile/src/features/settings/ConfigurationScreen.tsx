import {
  keyedControls,
  type SourceAction,
  type SourceChoice,
  type SourceControl,
  type SourceScope,
  type SourceState,
  useConfigurationEditor,
} from "@agenteschat/client/lib/configuration-editor";
import { sourceText } from "@agenteschat/client/lib/configuration-words";
import { errorText } from "@agenteschat/client/lib/errors";
import { diffLines } from "@agenteschat/ui/diff";
import { cloneElement, Fragment, type ReactElement, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  DiffView,
  EmptyState,
  Filters,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  IconButton,
  Locked,
  Notice,
  Refreshing,
  SearchField,
  Segmented,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { LabeledInput } from "@/ui/LabeledInput";
import { SPACE } from "@/ui/rhythm";
import { useConnectActions } from "../connectors/connect";
import { AgentFace } from "../shared/Face";
import { useHoldScreen } from "../shared/hold-screen";
import { useColors } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { copyText, MONO, successHaptic } from "../shared/parts";
import { useSplitGuard } from "../shared/SplitPanes";
import { confirmAction, Gap, SettingsPage } from "./parts";

const TONES = { neutral: undefined, waiting: "amber", done: "ok", danger: "danger" } as const;
const FACE = 32;

const toned = (state: SourceState | undefined) => {
  const tone = state && TONES[state.tone];
  return { ...(state ? { value: state.label } : {}), ...(tone ? { valueTone: tone } : {}) };
};

const choose = (choice: SourceChoice) =>
  void pickOne({ title: choice.label, options: choice.options, value: choice.value }).then((key) => {
    if (key !== null) choice.change(key);
  });

/** Few enough to stand side by side on a phone. */
const abreast = (row: SourceControl) => row.type === "choose" && !!row.compact && row.options.length < 4;

/** The rows a control is in a grouped list, or null for one that stands on its own. */
function listRows(row: SourceControl): ReactElement[] | null {
  switch (row.type) {
    case "open":
      return [
        <GroupedRow
          key="open"
          label={row.label}
          labelLines={0}
          sub={row.hint}
          subLines={0}
          chevron
          leading={row.agentId ? <AgentFace agentId={row.agentId} size={FACE} live={false} /> : undefined}
          {...toned(row.state)}
          {...(row.value
            ? {
                value: row.value,
                figure: /^\d+$/.test(row.value),
                ...(row.state ? { valueNote: row.state.label } : {}),
              }
            : {})}
          onPress={row.press}
        />,
      ];
    case "entry":
      return [
        <GroupedRow
          key="entry"
          label={row.label}
          labelLines={0}
          sub={row.hint}
          subLines={0}
          {...toned(row.state)}
          {...(row.action
            ? {
                action: {
                  label: row.action.label,
                  said: `${row.action.label}, ${row.label}`,
                  onPress: row.action.press,
                  disabled: row.action.disabled,
                },
              }
            : {})}
        />,
      ];
    case "facts":
      return row.facts.map((fact) => (
        <GroupedRow
          key={fact.label}
          label={fact.label}
          labelLines={0}
          wholeValue
          {...(fact.state ? toned(fact.state) : { value: fact.value })}
        />
      ));
    case "check":
      return [
        <GroupedRow
          key="check"
          label={row.label}
          labelLines={0}
          sub={row.hint}
          subLines={0}
          toggle={row.value}
          onPress={() => row.change(!row.value)}
        />,
      ];
    case "choose":
      return abreast(row)
        ? null
        : [
            <GroupedRow
              key="choose"
              label={row.label}
              labelLines={0}
              menu
              wholeValue
              value={row.options.find((o) => o.key === row.value)?.label}
              onPress={() => choose(row)}
            />,
          ];
    case "action":
      return row.primary || row.hint
        ? null
        : [
            <GroupedRow
              key="action"
              label={row.label}
              labelLines={0}
              danger={row.danger}
              accent={!row.danger}
              disabled={row.disabled || row.loading}
              onPress={row.press}
            />,
          ];
    default:
      return null;
  }
}

function Mono({ value }: { value: string }) {
  const c = useColors();
  return (
    <Text selectable variant="footnote" style={[styles.mono, { color: c.ink }]}>
      {value}
    </Text>
  );
}

function CodeRow({ label, value }: { label: string; value: string }) {
  const [open, setOpen] = useState(false);
  return (
    <GroupedList>
      <GroupedRow label={label} labelLines={0} expanded={open} onPress={() => setOpen(!open)} />
      {open ? (
        <View style={styles.box}>
          <Mono value={value} />
        </View>
      ) : null}
    </GroupedList>
  );
}

/** What stands on its own between the lists: a field, a file, a notice. */
function Alone({ row }: { row: SourceControl }) {
  const { t } = useTranslation();
  switch (row.type) {
    case "action":
      return (
        <>
          <GroupedList>
            <GroupedRow
              label={row.label}
              labelLines={0}
              danger={row.danger}
              accent={!row.danger}
              disabled={row.disabled || row.loading}
              onPress={row.press}
            />
          </GroupedList>
          {row.hint ? <GroupedFooter>{row.hint}</GroupedFooter> : null}
        </>
      );
    case "choose":
      return (
        <>
          <GroupedHeader>{row.label}</GroupedHeader>
          <Segmented wide="fit" items={row.options} value={row.value} onChange={row.change} />
        </>
      );
    case "field":
      return (
        <>
          <LabeledInput
            label={row.label}
            value={row.value}
            onChangeText={row.change}
            multiline={!!row.multiline}
            inputMode={row.numeric ? "numeric" : undefined}
          />
          {row.error ? (
            <GroupedFooter>
              <Text variant="footnote" tone="danger">
                {row.error}
              </Text>
            </GroupedFooter>
          ) : row.hint ? (
            <GroupedFooter>{row.hint}</GroupedFooter>
          ) : null}
        </>
      );
    case "filter":
      return (
        <View style={styles.filter}>
          <SearchField
            raised
            value={row.value}
            onChangeText={row.change}
            placeholder={row.label}
            accessibilityLabel={row.label}
          />
          {row.choices.length ? (
            <GroupedList>
              {row.choices.map((choice) => (
                <GroupedRow
                  key={choice.label}
                  label={choice.label}
                  menu
                  value={choice.options.find((o) => o.key === choice.value)?.label}
                  onPress={() => choose(choice)}
                />
              ))}
            </GroupedList>
          ) : null}
        </View>
      );
    case "copy":
      return (
        <>
          <GroupedHeader>{row.label}</GroupedHeader>
          <GroupedList>
            <View style={styles.copy}>
              <View style={styles.grow}>
                <Mono value={row.value} />
              </View>
              <IconButton
                small
                icon={row.copied ? "check" : "copy"}
                label={t(row.copied ? "common.copied" : "common.copy")}
                onPress={row.press}
              />
            </View>
          </GroupedList>
        </>
      );
    case "note":
      return row.tone || row.action ? (
        <Notice
          icon="info"
          tone={row.tone === "danger" ? "danger" : "neutral"}
          style={styles.notice}
          {...(row.action ? { action: { label: row.action.label, onPress: row.action.press } } : {})}
        >
          {row.label}
        </Notice>
      ) : (
        <GroupedFooter>{row.label}</GroupedFooter>
      );
    case "empty":
      return (
        <EmptyState
          size="panel"
          title={row.label}
          {...(row.hint ? { subtitle: row.hint } : {})}
          {...(row.action
            ? {
                action: (
                  <Button
                    variant={row.action.primary ? "primary" : "secondary"}
                    size="sm"
                    wrap
                    label={row.action.label}
                    disabled={row.action.disabled}
                    onPress={row.action.press}
                  />
                ),
              }
            : {})}
        />
      );
    case "code":
      return row.folded ? (
        <CodeRow label={row.label} value={row.value} />
      ) : (
        <>
          <GroupedHeader>{row.label}</GroupedHeader>
          <GroupedList>
            <View style={styles.box}>
              <Mono value={row.value} />
            </View>
          </GroupedList>
        </>
      );
    case "diff":
      return (
        <>
          <GroupedHeader>{row.label}</GroupedHeader>
          <DiffView lines={diffLines(row.before, row.after)} />
        </>
      );
    default:
      return null;
  }
}

/** Rows that follow each other share one list. */
function Rows({ rows }: { rows: SourceControl[] }) {
  const parts: { key: string; list: ReactElement[] | null; row: SourceControl }[] = [];
  for (const { key, item } of keyedControls(rows)) {
    const list = listRows(item)?.map((node) => cloneElement(node, { key: `${key}-${node.key}` })) ?? null;
    const last = parts.at(-1);
    if (list && last?.list) last.list.push(...list);
    else parts.push({ key, list, row: item });
  }
  return parts.map(({ key, list, row }, i) => (
    <Fragment key={key}>
      {i > 0 && spaced(row) ? <Gap /> : null}
      {list ? <GroupedList>{list}</GroupedList> : <Alone row={row} />}
    </Fragment>
  ));
}
/** A footer belongs to what is over it, and a header brings its own room. */
const spaced = (row: SourceControl) =>
  !(
    (row.type === "note" && !row.tone && !row.action) ||
    row.type === "copy" ||
    row.type === "diff" ||
    abreast(row) ||
    (row.type === "code" && !row.folded)
  );

/** The page's actions, docked: the main one first, what discards under it. Its Cancel is the way back in the bar. */
function Dock({ note, actions }: { note?: string; actions: SourceAction[] }) {
  return (
    <View style={styles.dock}>
      {note ? (
        <Text variant="footnote" tone="muted">
          {note}
        </Text>
      ) : null}
      {[...actions].reverse().map((action) => (
        <Button
          key={action.label}
          wide
          wrap
          variant={action.danger ? "text" : action.primary ? "primary" : "secondary"}
          danger={action.danger}
          label={action.label}
          disabled={action.disabled}
          loading={action.loading}
          onPress={action.press}
        />
      ))}
    </View>
  );
}

/**
 * Configuration sources, as the web's dialog: the library, then one page of a source at a time. The pages are this
 * screen's own, so the system's back goes up one of them, and asks first when that would lose something. `close`: what
 * leaves the library where it stands in place of another screen. Without it the screen itself goes.
 */
export function ConfigurationScreen({
  close,
  agentId,
  scope,
}: {
  close?: () => void;
  agentId?: string;
  scope?: SourceScope;
}) {
  const { t, i18n } = useTranslation();
  const { orgId } = useOrg();
  const toast = useToast();
  const { signInWith } = useConnectActions();
  const label = sourceText(i18n.language);
  const m = useConfigurationEditor({
    orgId,
    agentId,
    scope,
    language: i18n.language,
    error: (e) => errorText(t, e),
    say: (title) => {
      successHaptic();
      toast({ title, icon: "check" });
    },
    copy: async (value, sensitive) => {
      if (!(await copyText(value, { sensitive }))) throw new Error();
      successHaptic();
    },
    client: "mobile",
    open: async (url, name) => {
      const result = await signInWith(url, name, {});
      if (result.kind === "failed") throw result.error ?? new Error();
      return result.kind === "done" ? "returned" : "closed";
    },
  });
  const up = m.back ? m.back.press : close && (() => m.leave(close));
  useHoldScreen(!!up || m.guarded, ({ repeat, away }) => {
    if (m.busy) return;
    if (up && !away) up();
    else m.leave(repeat);
  });
  useSplitGuard(m.guarded ? m.leave : null);
  const { alert, cancel } = m;
  // The system asks once for each question: a render while it is up is not another one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the question alone
  useEffect(() => {
    if (!alert) return;
    confirmAction({
      title: alert.title,
      text: [alert.message, alert.detail].filter(Boolean).join("\n\n"),
      action: alert.action,
      cancel: alert.cancel,
      destructive: alert.danger,
      onConfirm: alert.run,
      onCancel: cancel,
    });
  }, [alert]);
  const docked = m.footer?.actions.filter((a) => a.primary || a.danger) ?? [];
  const current = m.tabs.find((tab) => tab.current);
  return (
    <SettingsPage
      key={m.at}
      title={
        m.inside && !m.under
          ? (m.source ?? t("skills.configurationSources"))
          : m.back
            ? m.heading
            : t("skills.configurationSources")
      }
      subtitle={m.under ? m.source : m.description}
      busy={m.busy && !docked.length}
      {...(m.add ? { actions: [{ icon: "plus", sf: "plus", label: m.add.label, onPress: m.add.press }] } : {})}
      {...(m.refresh && !m.loading ? { onRefresh: async () => m.refresh?.() } : {})}
      {...(docked.length && !m.loading ? { bottom: <Dock note={m.footer?.note} actions={docked} /> } : {})}
    >
      {m.inside && !m.under && current ? (
        <Filters
          items={m.tabs}
          value={current.key}
          onChange={(key) => m.tabs.find((tab) => tab.key === key)?.select()}
        />
      ) : null}
      {m.problem ? (
        <Notice
          icon="info"
          tone="danger"
          style={styles.notice}
          {...(m.problem.action ? { action: { label: m.problem.action.label, onPress: m.problem.action.press } } : {})}
        >
          {m.problem.text}
        </Notice>
      ) : null}
      {m.notice ? (
        <Notice icon="info" style={styles.notice}>
          {m.notice}
        </Notice>
      ) : null}
      {m.failed ? (
        <EmptyState
          size="panel"
          icon="cloud"
          title={m.failed.text}
          action={<Button variant="primary" size="sm" wrap label={label("retry")} onPress={m.failed.retry} />}
        />
      ) : m.loading ? (
        <SkeletonList />
      ) : (
        <Refreshing busy={m.refreshing} label={t("common.loading")}>
          <Locked when={m.locked}>
            {keyedControls(m.groups).map(({ key, item }) => (
              <Fragment key={key}>
                {item.title ? (
                  <GroupedHeader>{item.title}</GroupedHeader>
                ) : item.rows[0] && spaced(item.rows[0]) ? (
                  <Gap />
                ) : null}
                <Rows rows={item.rows} />
                {item.hint ? <GroupedFooter>{item.hint}</GroupedFooter> : null}
              </Fragment>
            ))}
          </Locked>
        </Refreshing>
      )}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  mono: { fontFamily: MONO },
  box: { paddingHorizontal: SPACE[4], paddingVertical: SPACE[3] },
  copy: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[2],
    paddingLeft: SPACE[4],
    paddingRight: SPACE[2],
    paddingVertical: SPACE[2],
  },
  grow: { flex: 1, minWidth: 0 },
  filter: { gap: SPACE[3] },
  notice: { marginTop: SPACE[2], marginBottom: SPACE[2] },
  dock: { gap: SPACE[2] },
});
