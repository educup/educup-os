import {
  keyedControls,
  type SourceControl,
  type SourceScope,
  useConfigurationEditor,
} from "@agenteschat/client/lib/configuration-editor";
import { sourceText } from "@agenteschat/client/lib/configuration-words";
import { errorText } from "@agenteschat/client/lib/errors";

import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { Button, GroupedFooter, GroupedHeader, GroupedList, GroupedRow, SkeletonList, Text } from "@/ui";
import { LabeledInput } from "@/ui/LabeledInput";
import { useConnectActions } from "../connectors/connect";
import { copyText } from "../shared/parts";
import { Gap, SettingsPage } from "./parts";

function SourceRow({ row, busy }: { row: SourceControl; busy: boolean }) {
  switch (row.type) {
    case "action":
      return row.primary ? (
        <Button label={row.label} variant="primary" disabled={busy || row.disabled} onPress={row.press} />
      ) : (
        <GroupedList>
          <GroupedRow
            label={row.label}
            labelLines={4}
            sub={row.hint}
            subLines={6}
            danger={row.danger}
            disabled={busy || row.disabled}
            onPress={row.press}
          />
        </GroupedList>
      );
    case "field":
      return <LabeledInput label={row.label} value={row.value} onChangeText={row.change} multiline={!!row.multiline} />;
    case "check":
      return (
        <GroupedList>
          <GroupedRow
            label={row.label}
            labelLines={4}
            sub={row.hint}
            toggle={row.value}
            disabled={busy}
            onPress={() => row.change(!row.value)}
          />
        </GroupedList>
      );
    case "choose":
      return (
        <>
          <GroupedHeader>{row.label}</GroupedHeader>
          <GroupedList>
            {row.options.map((item) => (
              <GroupedRow
                key={item.key}
                label={item.label}
                labelLines={6}
                checked={item.key === row.value}
                disabled={busy}
                onPress={() => row.change(item.key)}
              />
            ))}
          </GroupedList>
        </>
      );
    case "code":
      return (
        <>
          <GroupedHeader>{row.label}</GroupedHeader>
          <Text selectable variant="footnote">
            {row.value}
          </Text>
        </>
      );
    case "text":
      return <GroupedFooter>{row.hint ? row.label + " · " + row.hint : row.label}</GroupedFooter>;
  }
}

export function ConfigurationScreen({
  close,
  agentId,
  scope,
}: {
  close: () => void;
  agentId?: string;
  scope?: SourceScope;
}) {
  const { t, i18n } = useTranslation();
  const { orgId } = useOrg();
  const { signInWith } = useConnectActions();
  const label = sourceText(i18n.language);
  const m = useConfigurationEditor({
    orgId,
    agentId,
    scope,
    language: i18n.language,
    error: (e) => errorText(t, e),
    copy: async (value) => {
      if (!(await copyText(value, { sensitive: true }))) throw new Error();
    },
    client: "mobile",
    open: async (url, name) => {
      const result = await signInWith(url, name, {});
      if (result.kind === "failed") throw result.error ?? new Error();
      return result.kind === "done" ? "returned" : "closed";
    },
  });
  return (
    <SettingsPage
      title={t("skills.configurationSources")}
      subtitle={m.header}
      keyboard
      onRefresh={async () => {
        if (!m.busy && !m.secret && !m.alert) m.refresh();
      }}
    >
      {m.alert ? (
        <>
          <GroupedHeader>{m.alert.label}</GroupedHeader>
          <GroupedFooter>{m.alert.message}</GroupedFooter>
          <GroupedList>
            <GroupedRow label={label("confirm")} danger={m.alert.danger} onPress={m.alert.run} />
            <GroupedRow label={label("cancel")} onPress={m.cancel} />
          </GroupedList>
        </>
      ) : (
        <>
          <GroupedList>
            {m.back ? <GroupedRow label={label("return")} disabled={m.busy} onPress={m.back} /> : null}
            <GroupedRow label={t("common.close")} disabled={m.busy} onPress={close} />
          </GroupedList>
          {m.problem ? (
            <>
              <GroupedFooter>{m.problem}</GroupedFooter>
              <Button label={label("retry")} onPress={m.refresh} variant="secondary" />
            </>
          ) : null}
          {m.notice ? <GroupedFooter>{m.notice}</GroupedFooter> : null}
          {m.waiting ? (
            <SkeletonList />
          ) : (
            <>
              {m.tabs.length ? (
                <>
                  <Gap />
                  <GroupedList>
                    {m.tabs.map((tab) => (
                      <GroupedRow
                        key={tab.key}
                        label={tab.label}
                        checked={tab.current}
                        disabled={m.busy}
                        onPress={tab.select}
                      />
                    ))}
                  </GroupedList>
                </>
              ) : null}
              {keyedControls(m.groups).map(({ key, item }) => (
                <Fragment key={key}>
                  <Gap />
                  <GroupedHeader>{item.title}</GroupedHeader>
                  {keyedControls(item.rows).map((r) => (
                    <SourceRow key={r.key} row={r.item} busy={m.busy} />
                  ))}
                </Fragment>
              ))}
            </>
          )}
        </>
      )}
    </SettingsPage>
  );
}
