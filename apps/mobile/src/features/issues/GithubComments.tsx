import { useGithubComments, useTaskRepository } from "@agenteschat/client";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { Button, SCREEN_X, Text } from "@/ui";
import { openLink } from "../links/open-link";
import { useMeId, useOrgId } from "../shared/hooks";
import { TextArea } from "../shared/TextArea";

/** The panel of a public project's issue. In a project shared as tasks its comments are in the conversation (ADR 0328). */
export function GithubComments({ id, projectId }: { id: string; projectId?: string }) {
  const orgId = useOrgId();
  const userId = useMeId();
  if (useTaskRepository(orgId, projectId).shared) return null;
  return <External key={JSON.stringify([id, orgId, userId])} orgId={orgId} id={id} />;
}

function External({ orgId, id }: { orgId: string; id: string }) {
  const { t, i18n } = useTranslation();
  const [open, toggle] = useState(false);
  const c = useGithubComments(orgId, id, open);
  const busy = c.state === "sending";
  return (
    <View style={{ gap: 8, paddingHorizontal: SCREEN_X }}>
      <Button
        variant="text"
        label={t("common.githubExternal")}
        disabled={busy}
        onPress={() => {
          c.cancel();
          toggle(!open);
        }}
      />
      {open && (
        <>
          <Button variant="text" label={t("common.reload")} disabled={busy} onPress={c.refresh} />
          {c.loaded && !c.url && (
            <Text variant="small" tone="muted">
              {t("common.githubUnavailable")}
            </Text>
          )}
          {c.url && (
            <>
              {c.comments.map((comment) => (
                <View key={comment.id}>
                  <Button
                    variant="text"
                    label={"@" + comment.author + " · " + new Date(comment.createdAt).toLocaleString(i18n.language)}
                    onPress={() => openLink(comment.url)}
                  />
                  <Text>{comment.body}</Text>
                </View>
              ))}
              <Text>{t("common.githubAudience", { url: c.url })}</Text>
              <Button
                variant="text"
                label={t("common.githubOpen")}
                onPress={() => {
                  if (c.url) openLink(c.url);
                }}
              />
              {c.confirmed ? (
                <>
                  <Text>{c.body.trim()}</Text>
                  <Button variant="ghost" disabled={busy} label={t("common.cancel")} onPress={c.cancel} />
                  <Button
                    variant="primary"
                    disabled={busy}
                    label={t("common.githubPublish")}
                    onPress={() => void c.publish()}
                  />
                </>
              ) : (
                <>
                  <TextArea
                    accessibilityLabel={t("common.githubExternal")}
                    value={c.body}
                    maxLength={8000}
                    onChangeText={c.edit}
                    editable={!busy}
                  />
                  <Button variant="ghost" disabled={!c.allowed} label={t("common.githubConfirm")} onPress={c.confirm} />
                </>
              )}
            </>
          )}
          {c.state === "uncertain" && <Text accessibilityRole="alert">{t("common.githubUnconfirmed")}</Text>}
          {c.state === "sent" && <Text>{t("common.githubPublished")}</Text>}
        </>
      )}
    </View>
  );
}
