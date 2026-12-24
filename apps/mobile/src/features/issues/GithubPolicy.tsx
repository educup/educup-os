import type { Issue } from "@agenteschat/client";
import { githubStateKey } from "@agenteschat/client/lib/github-filters";
import { policies, useGithubPolicy } from "@agenteschat/client/lib/github-policy";
import { can } from "@agenteschat/client/lib/permissions";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, SCREEN_X, Text } from "@/ui";
import { pickOne } from "../shared/PickerSheet";
import { TextArea } from "../shared/TextArea";
import { ProjectTitles } from "./ProjectTitles";

export function GithubPolicy({ issue }: { issue: Issue }) {
  const { orgId, org } = useOrg();
  const c = useGithubPolicy(orgId, issue);
  const { t } = useTranslation();
  if (!can(org, "post")) return null;
  const choose = async () => {
    const value = await pickOne({
      title: t("common.githubPolicy"),
      value: c.current,
      options: policies.map((key) => ({ key, label: t(`common.githubPolicy_${key}`) })),
    });
    if (value) c.choose(value);
  };
  return (
    <View style={{ gap: 8, paddingHorizontal: SCREEN_X }}>
      <Button variant="text" label={t(c.open ? "common.githubLess" : "common.githubPrAdd")} onPress={c.show} />
      {c.open && (
        <>
          <Text>{t("common.githubPolicy")}</Text>
          <Button
            variant="text"
            label={t(`common.githubPolicy_${c.current}`)}
            disabled={c.busy}
            onPress={() => void choose()}
          />
          <Text variant="small" tone="muted">
            {t("common.githubPolicyNote")}
          </Text>
          <TextArea
            multiline={false}
            minHeight={44}
            value={c.url}
            accessibilityLabel={t("common.githubPrAdd")}
            onChangeText={c.setUrl}
            autoCapitalize="none"
            keyboardType="url"
            autoCorrect={false}
            placeholder="https://github.com/org/repo/pull/123"
          />
          {c.url && !c.valid ? <Text>{t("common.githubPrInvalid")}</Text> : null}
          {c.failed && <Text>{t("common.githubLinkFailed")}</Text>}
          <Button variant="ghost" disabled={!c.valid || c.busy} label={t("common.githubPrAdd")} onPress={c.link} />
        </>
      )}
    </View>
  );
}

export function GithubHealth({ issue }: { issue: Issue }) {
  const { org } = useOrg();
  const { t, i18n } = useTranslation();
  const [open, show] = useState(false);
  const sync = issue.githubSync;
  if (!sync) return null;
  return (
    <View style={{ paddingHorizontal: SCREEN_X }}>
      <Text>
        {[
          t("issues.github.label"),
          sync.draft ? t("githubApp.draft") : null,
          t(githubStateKey(sync.state)),
          sync.lastSuccess
            ? t("common.githubLastSuccess", { date: new Date(sync.lastSuccess).toLocaleString(i18n.language) })
            : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </Text>
      {(sync.state === "error" || sync.state === "conflict") && <Text>{t("common.githubSyncHint")}</Text>}
      {org && issue.project && can(org, "manage_connectors") && (
        <>
          <Button variant="text" label={t("common.githubManage")} onPress={() => show(!open)} />
          {open && <ProjectTitles key={issue.project.id} projectId={issue.project.id} />}
        </>
      )}
    </View>
  );
}
