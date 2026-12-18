import type { useProjectTitles } from "@agenteschat/client";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { GroupedFooter, GroupedHeader, GroupedRow, Locked } from "@/ui";
import { LabeledInput } from "@/ui/LabeledInput";

type Actions = ReturnType<typeof useProjectTitles>["privateActions"];
export function PrivateIssue({ actions: a }: { actions: Actions }) {
  const { t } = useTranslation();
  const f = a.form;
  return (
    <>
      {a.loading && <GroupedFooter>{t("common.loading")}</GroupedFooter>}
      {a.denied && (
        <>
          <GroupedFooter>{t("githubApp.privateUnavailable")}</GroupedFooter>
          <GroupedRow label={t("common.retry")} onPress={a.retry} />
        </>
      )}
      {f ? (
        <>
          <Locked when={a.saving}>
            {f.review ? (
              <>
                <GroupedHeader>{t("githubApp.privateConfirm")}</GroupedHeader>
                <GroupedFooter>{f.preview.join("\n\n")}</GroupedFooter>
              </>
            ) : (
              <>
                <GroupedHeader>{f.label}</GroupedHeader>
                {f.inputs.map((input) => (
                  <LabeledInput
                    key={input.label}
                    label={input.label}
                    multiline={input.multi}
                    value={input.value}
                    maxLength={input.max}
                    onChangeText={input.change}
                  />
                ))}
                {f.options.map((o) => (
                  <GroupedRow key={o.id} label={o.name} labelLines={0} checked={o.checked} onPress={o.pick} />
                ))}
                {f.more && <GroupedRow label={t("githubApp.privateMore")} onPress={f.more} />}
              </>
            )}
            <GroupedRow
              disabled={!f.valid || a.saving}
              label={t(
                a.saving ? "common.loading" : f.review ? "githubApp.savePrivateTitle" : "githubApp.reviewPrivateTitle",
              )}
              onPress={f.submit}
            />
          </Locked>
          <GroupedRow label={t("common.cancel")} onPress={f.back} disabled={a.saving} />
        </>
      ) : (
        <>
          {a.actions.map((action) =>
            !a.editable && action.id === "comment" ? null : (
              <Fragment key={action.id}>
                <GroupedRow label={action.label} labelLines={0} onPress={a.editable ? action.pick : undefined} />
                {action.id !== "comment" && (
                  <GroupedFooter>{action.value || t("githubApp.privateEmpty")}</GroupedFooter>
                )}
              </Fragment>
            ),
          )}
          {a.older && <GroupedFooter>{t("githubApp.privateOlder")}</GroupedFooter>}
          {a.comments?.map((c) => (
            <GroupedFooter
              key={c.id}
            >{`${[c.author ? `@${c.author}` : t("githubApp.privateEmpty"), new Date(c.createdAt).toLocaleString()].join(" · ")}\n${c.body}`}</GroupedFooter>
          ))}
          <GroupedRow label={t("common.close")} onPress={a.close} />
        </>
      )}
    </>
  );
}
