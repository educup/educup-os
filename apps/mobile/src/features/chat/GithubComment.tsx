import type { GithubCommentMark, useGithubComment } from "@agenteschat/client/lib/github-comment";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import { haptics, ProviderLogo, Text, ToggleSwitch } from "@/ui";

type T = ReturnType<typeof useTranslation>["t"];

/** Over a task's field: whether what is written goes to its GitHub issue too (ADR 0328). */
export function GithubCommentRow({ comment }: { comment: ReturnType<typeof useGithubComment> }) {
  const { t } = useTranslation();
  const { offer, on, set } = comment;
  if (!offer) return null;
  const { repository } = offer;
  const where = offer.public
    ? t("issues.githubComment.public", { repository })
    : t("issues.githubComment.where", { repository });
  return (
    <Pressable
      onPress={() => {
        haptics.toggle(!on);
        set(!on);
      }}
      accessibilityRole="switch"
      accessibilityLabel={t("issues.githubComment.also")}
      accessibilityHint={where}
      accessibilityState={{ checked: on }}
      style={styles.row}
    >
      <ProviderLogo id="github" size="xs" />
      <View style={styles.words}>
        <Text variant="footnote">{t("issues.githubComment.also")}</Text>
        {on ? (
          <Text variant="caption" tone={offer.public ? undefined : "muted"}>
            {where}
          </Text>
        ) : null}
      </View>
      <ToggleSwitch value={on} />
    </Pressable>
  );
}

export function githubCommentLabel(t: T, { way, login, state }: GithubCommentMark) {
  if (state === "failed") return t("issues.githubComment.failed");
  if (state === "sending") return t("issues.githubComment.sending");
  return way === "in" && login ? t("issues.githubComment.from", { login }) : t("issues.githubComment.sent");
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, paddingHorizontal: 12 },
  words: { flex: 1 },
});
