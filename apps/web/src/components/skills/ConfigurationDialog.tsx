import {
  keyedControls,
  type SourceControl,
  useConfigurationEditor,
} from "@agenteschat/client/lib/configuration-editor";
import { sourceText } from "@agenteschat/client/lib/configuration-words";
import { errorText } from "@agenteschat/client/lib/errors";
import {
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Input,
  Locked,
  Section,
  Select,
  SettingRow,
  Textarea,
} from "@agenteschat/ui";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { copyText } from "@/lib/context-menu";
import { oauthReturnPath } from "@/lib/desktop";
import { navigateAway } from "@/lib/navigate";
import "./configuration.css";

function Control({ row }: { row: SourceControl }) {
  const id = useId();
  switch (row.type) {
    case "action":
      return row.hint && !row.disabled && !row.danger ? (
        <SettingRow title={row.label} sub={row.hint} onOpen={row.press} />
      ) : (
        <div className="cfg-action">
          <Button
            variant={row.danger ? "danger" : row.primary ? "primary" : "default"}
            disabled={row.disabled}
            onClick={row.press}
          >
            {row.label}
          </Button>
          {row.hint && <span>{row.hint}</span>}
        </div>
      );
    case "field":
      return (
        <Field label={row.label}>
          {row.multiline ? (
            <Textarea rows={12} value={row.value} onChange={(e) => row.change(e.target.value)} spellCheck={false} />
          ) : (
            <Input
              type={row.search ? "search" : "text"}
              value={row.value}
              onChange={(e) => row.change(e.target.value)}
            />
          )}
        </Field>
      );
    case "choose":
      return (
        <Field label={row.label}>
          <Select
            options={row.options.map((o) => ({ value: o.key, label: o.label }))}
            value={row.value}
            onValueChange={row.change}
          />
        </Field>
      );
    case "check":
      return (
        <SettingRow title={row.label} htmlFor={id} sub={row.hint}>
          <Checkbox id={id} checked={row.value} onCheckedChange={row.change} />
        </SettingRow>
      );
    case "code":
      return (
        <div className="cfg-code">
          <span>{row.label}</span>
          <pre dir="ltr" translate="no" data-private={row.secret || undefined}>
            {row.value}
          </pre>
        </div>
      );
    case "text":
      return (
        <div className="cfg-info">
          <span>{row.label}</span>
          {row.hint && <span className="cfg-info-hint">{row.hint}</span>}
        </div>
      );
  }
}
export default function ConfigurationDialog({ agentId, onClose }: { agentId?: string; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const label = sourceText(i18n.language);
  const m = useConfigurationEditor({
    orgId: org.id,
    agentId,
    language: i18n.language,
    advanced: true,
    error: (e) => errorText(t, e),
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
  const dismiss = () => {
    if (!m.busy) {
      if (m.alert) m.cancel();
      else onClose();
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) dismiss();
      }}
      title={m.alert?.label ?? t("skills.configurationSources")}
      closeLabel={t("common.close")}
      description={m.alert?.message ?? m.header}
      size={m.alert ? "sm" : "lg"}
    >
      {m.alert ? (
        <DialogFooter>
          <Button onClick={m.cancel}>{label("cancel")}</Button>
          <Button variant={m.alert.danger ? "danger" : "primary"} onClick={m.alert.run}>
            {label("confirm")}
          </Button>
        </DialogFooter>
      ) : (
        <>
          <Locked when={m.busy}>
            <DialogBody>
              {m.waiting ? (
                <LoadingList count={3} avatar={false} />
              ) : (
                <div className="cfg-view">
                  {m.tabs.length > 0 && (
                    <nav aria-label={t("skills.configurationSources")} className="cfg-nav">
                      {m.tabs.map((tab) => (
                        <Button
                          key={tab.key}
                          size="sm"
                          variant={tab.current ? "primary" : "ghost"}
                          aria-current={tab.current ? "page" : undefined}
                          onClick={tab.select}
                        >
                          {tab.label}
                        </Button>
                      ))}
                    </nav>
                  )}
                  {keyedControls(m.groups).map(({ key, item: g }) => (
                    <Section title={g.title} key={key}>
                      <div className="cfg-rows">
                        {keyedControls(g.rows).map(({ key: itemKey, item: row }) => (
                          <Control key={itemKey} row={row} />
                        ))}
                      </div>
                    </Section>
                  ))}
                </div>
              )}
            </DialogBody>
          </Locked>
          <DialogFooter>
            {m.problem && (
              <div className="cfg-notice" role="alert">
                {m.problem}
              </div>
            )}
            {!!m.notice && (
              <div className="cfg-notice" role="status">
                {m.notice}
              </div>
            )}
            {m.back && (
              <Button disabled={m.busy} onClick={m.back}>
                {label("return")}
              </Button>
            )}
            {!m.secret && (
              <Button loading={m.busy} disabled={m.waiting} onClick={m.refresh}>
                {label(m.problem ? "retry" : "refresh")}
              </Button>
            )}
            <Button disabled={m.busy} onClick={onClose}>
              {t("common.close")}
            </Button>
          </DialogFooter>
        </>
      )}
    </Dialog>
  );
}
