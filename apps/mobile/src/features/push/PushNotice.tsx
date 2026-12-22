import { usePathname } from "expo-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking, StyleSheet, View } from "react-native";
import { usePush } from "@/providers/push";
import { Button, LineIcon, Text } from "@/ui";
import { CARD_PAD, SCREEN_X, SPACE } from "@/ui/rhythm";
import { useColors } from "../shared/hooks";
import { useSurface } from "../shared/parts";

/**
 * On top of Conversas while this phone gets no notifications and the person didn't choose so in the app
 * (`pushNoticeFor`): what they miss, and the one press that fixes it, the system's prompt or its settings once it was
 * refused. "Not now" puts it away for good.
 */
export function PushNotice() {
  const { t } = useTranslation();
  const c = useColors();
  const surface = useSurface();
  const { notice, dismissNotice, ask } = usePush();
  const [asking, setAsking] = useState(false);
  // Our sheet says it already while it is up.
  const asked = usePathname() === "/push-ask";
  if (!notice || asked) return null;
  const fix = async () => {
    if (notice === "settings") return void Linking.openSettings();
    setAsking(true);
    await ask().catch(() => false);
    setAsking(false);
  };
  return (
    <View style={styles.list}>
      <View style={[styles.card, surface]}>
        <View style={styles.line} accessible accessibilityRole="summary">
          <LineIcon name="bell" variant="callout" size={16} color={c.amber} />
          <View style={styles.words}>
            <Text variant="callout" tone="ink">
              {t("mobile.push.notice.title")}
            </Text>
            <Text variant="footnote" tone="muted">
              {t(notice === "settings" ? "mobile.push.notice.settings" : "mobile.push.notice.text")}
            </Text>
          </View>
        </View>
        <View style={styles.acts}>
          <Button
            variant="primary"
            size="sm"
            loading={asking}
            label={t(notice === "settings" ? "mobile.common.openSettings" : "mobile.push.ask.on")}
            onPress={fix}
          />
          <Button
            variant="ghost"
            size="sm"
            disabled={asking}
            label={t("mobile.push.ask.later")}
            onPress={dismissNotice}
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: SCREEN_X, paddingTop: SPACE[1], paddingBottom: SPACE[2] },
  card: { borderRadius: 20, padding: CARD_PAD, gap: SPACE[3] },
  line: { flexDirection: "row", alignItems: "flex-start", gap: SPACE[2] },
  words: { flex: 1, minWidth: 0, gap: SPACE[1] },
  acts: { flexDirection: "row", flexWrap: "wrap", gap: SPACE[2] },
});
