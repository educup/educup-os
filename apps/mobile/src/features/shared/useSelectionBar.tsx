import { useIsFocused, useNavigation } from "expo-router";
import { useEffect, useLayoutEffect } from "react";
import { useTranslation } from "react-i18next";
import { BackHandler, Platform } from "react-native";
import { IconButton } from "@/ui";

/** Android's contextual bar: the count is the bar's title and its close button ends the choice. */
export const CONTEXTUAL = Platform.OS === "android";

/**
 * Choosing several rows on Android is Material 3's contextual bar: a close button where the back arrow was, no word on
 * the right (the dock has the actions), and the system's back ends the choice before it leaves the screen. iOS ends it
 * with the bar's word, which the screen sets.
 */
export function useSelectionBar(selecting: boolean, stop: () => void) {
  const { t } = useTranslation();
  const closeLabel = t("mobile.common.close");
  const navigation = useNavigation();
  useLayoutEffect(() => {
    if (!CONTEXTUAL) return;
    navigation.setOptions({
      headerLeft: selecting ? () => <IconButton icon="x" label={closeLabel} onPress={stop} /> : undefined,
    });
  }, [navigation, selecting, closeLabel, stop]);
  const focused = useIsFocused();
  useEffect(() => {
    if (!CONTEXTUAL || !selecting || !focused) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      stop();
      return true;
    });
    return () => sub.remove();
  }, [selecting, focused, stop]);
}
