import { type AppsList, useProjectDraft, useRoles } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { TextInput } from "react-native";
import {
  Button,
  GroupedField,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  useFieldText,
  useTheme,
} from "@/ui";

import { chooseAction } from "./parts";

function EditorRole({ orgId, editor }: { orgId: string; editor: ReturnType<typeof useProjectDraft> }) {
  const { t } = useTranslation();
  const roles = useRoles(orgId).data?.roles.filter((r) => r.kind === "custom") ?? [];
  return (
    <GroupedRow
      label={t("apps.projectRole")}
      sub={roles.find((r) => r.id === editor.role)?.name ?? t("apps.projectPrivate")}
      onPress={() =>
        chooseAction(
          t("apps.projectRole"),
          [
            { label: t("apps.projectPrivate"), onPress: () => editor.setRole("") },
            ...roles.map((r) => ({ label: r.name, onPress: () => editor.setRole(r.id) })),
          ],
          t("common.cancel"),
        )
      }
    />
  );
}

export function AppProjects({ catalog }: { catalog: NonNullable<AppsList["catalog"]> }) {
  const { t } = useTranslation();
  const e = useProjectDraft(catalog.orgId);
  const d = e.draft;
  const { head, live } = e;
  const style = [useFieldText("callout"), { color: useTheme().colors.ink }];
  if (!catalog.manage && !catalog.projects?.length) return null;
  return (
    <>
      <GroupedHeader>{t("apps.projectTitle")}</GroupedHeader>
      {e.error != null && <GroupedFooter>{errorText(t, e.error)}</GroupedFooter>}
      {d ? (
        <>
          <GroupedList>
            <GroupedField label={t("apps.projectRevision", { name: d.name, revision: d.revision })}>
              <TextInput
                style={style}
                editable={!e.busy}
                accessibilityLabel={t("apps.projectPreview")}
                multiline
                maxLength={16000}
                value={e.text}
                onChangeText={e.setText}
              />
            </GroupedField>
          </GroupedList>
          <GroupedHeader>{t("apps.projectPreview")}</GroupedHeader>
          <GroupedFooter>{e.text}</GroupedFooter>
          <Button
            variant="primary"
            disabled={e.busy || !e.dirty}
            onPress={() => void e.save()}
            label={t("apps.projectSave")}
          />
          <Button
            variant="secondary"
            disabled={e.busy}
            onPress={e.close}
            label={e.dirty ? t("apps.projectDiscard") : t("common.close")}
          />
          {!e.dirty && (
            <>
              {e.receipts
                .slice()
                .reverse()
                .map((r) => (
                  <Fragment key={r.sequence}>
                    <GroupedFooter>
                      {t("apps.releaseNotice", {
                        n: r.sequence,
                        status: t(`apps.release${r.state}`),
                        sha: r.commit.slice(0, 10),
                      })}
                    </GroupedFooter>
                    {d.publisher && r.state === "published" && r.sequence !== (live?.target ?? live?.sequence) && (
                      <Button
                        disabled={e.busy}
                        variant="secondary"
                        onPress={() => void e.release("rollback", r.sequence)}
                        label={t("apps.releaseRollback", { n: r.sequence })}
                      />
                    )}
                  </Fragment>
                ))}
              {d.publisher && (
                <Button
                  disabled={e.busy}
                  variant="secondary"
                  onPress={() => void e.queue()}
                  label={t("apps.releaseQueue")}
                />
              )}
              {head && (
                <>
                  <Button
                    disabled={e.busy}
                    variant="secondary"
                    onPress={() => void e.release("publish", head.sequence)}
                    label={t("apps.releasePublish", { n: head.revision })}
                  />
                  <Button
                    disabled={e.busy}
                    variant="secondary"
                    onPress={() => void e.release("cancel", head.sequence)}
                    label={t("apps.releaseCancel", { n: head.revision })}
                  />
                </>
              )}
            </>
          )}
          {!e.dirty &&
            d.checkpoints.map((n) => (
              <Button
                key={n}
                variant="secondary"
                disabled={e.busy}
                onPress={() => void e.restore(n)}
                label={t("apps.projectRestore", { revision: n })}
              />
            ))}
        </>
      ) : (
        <>
          {catalog.projects?.length ? (
            <GroupedList>
              {catalog.projects.map((p) => (
                <GroupedRow key={p.id} label={p.name} onPress={() => void e.open(p.id)} chevron />
              ))}
            </GroupedList>
          ) : null}
          {catalog.manage && (
            <>
              <GroupedList>
                <GroupedField label={t("apps.projectName")}>
                  <TextInput
                    style={style}
                    accessibilityLabel={t("apps.projectName")}
                    value={e.name}
                    maxLength={80}
                    onChangeText={e.setName}
                  />
                </GroupedField>
                <GroupedRow
                  label={t("apps.projectTemplate")}
                  sub={e.template === "website" ? t("apps.projectSite") : t("apps.projectBlank")}
                  onPress={() => e.setTemplate(e.template === "website" ? "blank" : "website")}
                />
                <EditorRole orgId={catalog.orgId} editor={e} />
              </GroupedList>
              <Button
                variant="primary"
                disabled={e.busy || !e.name.trim()}
                onPress={() => void e.create()}
                label={t("apps.projectCreate")}
              />
            </>
          )}
        </>
      )}
    </>
  );
}
