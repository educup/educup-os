import { requireOptionalNativeModule } from "expo";
import Constants from "expo-constants";
import { getLocales } from "expo-localization";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Alert, AppState, Linking, Platform } from "react-native";
import { APP_VARIANT } from "@/config";
import { readValueSync, STORED, writeValueSync } from "./storage";
import { appleUpdate, HOUR, shouldOffer, startStoreUpdate } from "./store-update";
import { followAppActive } from "./useAppActive";

const play =
  Platform.OS === "android"
    ? requireOptionalNativeModule<{ check(version: number): Promise<string> }>("PlayUpdate")
    : null;

async function available(signal: AbortSignal) {
  const config = Constants.expoConfig;
  if (Platform.OS === "android" && play && config?.android?.package) {
    const version = await play.check(0);
    if (!/^[1-9]\d*$/.test(version)) return;
    return {
      version,
      url: `https://play.google.com/store/apps/details?id=${encodeURIComponent(config.android.package)}`,
    };
  }
  if (Platform.OS !== "ios" || !config?.ios?.bundleIdentifier || !config.version) return;
  const bundle = config.ios.bundleIdentifier;
  const region = getLocales()[0].regionCode;
  const country = region && /^[a-z]{2}$/i.test(region) ? `&country=${region}` : "";
  const response = await fetch(`https://itunes.apple.com/lookup?bundleId=${encodeURIComponent(bundle)}${country}`, {
    signal,
    credentials: "omit",
  });
  if (response.ok) return appleUpdate(await response.json(), bundle, config.version);
}

export function useStoreUpdate(ready: boolean) {
  const { t } = useTranslation();
  useEffect(() => {
    if (!ready || __DEV__ || APP_VARIANT !== "production" || process.env.EXPO_PUBLIC_PICTURES) return;
    let nextLookup = 0;
    let pending: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let showing = false;
    const check = async () => {
      if (pending || AppState.currentState !== "active") return;
      if (showing) {
        timer = setTimeout(() => void check(), HOUR);
        return;
      }
      // Play also resumes a previously accepted installation on return to the foreground.
      if (Platform.OS === "ios" && Date.now() < nextLookup) {
        timer = setTimeout(() => void check(), nextLookup - Date.now());
        return;
      }
      const controller = new AbortController();
      pending = controller;
      const timeout = setTimeout(() => controller.abort(), 10000);
      try {
        const update = await available(controller.signal);
        if (controller.signal.aborted || AppState.currentState !== "active") return;
        const lastLookup = Date.now();
        nextLookup = lastLookup + HOUR;
        if (!update || !shouldOffer(update.version, readValueSync(STORED.updatePrompt), lastLookup)) return;
        showing = true;
        writeValueSync(STORED.updatePrompt, `${update.version}:${lastLookup}`);
        const dismiss = () => {
          showing = false;
        };
        const install = async () => {
          try {
            await startStoreUpdate(update, play, (url) => Linking.openURL(url));
          } catch {
            Alert.alert(t("mobile.storeUpdate.failed"));
          } finally {
            dismiss();
          }
        };
        Alert.alert(
          t("mobile.storeUpdate.title"),
          t("mobile.storeUpdate.body"),
          [
            { text: t("mobile.storeUpdate.later"), style: "cancel", onPress: dismiss },
            { text: t("mobile.storeUpdate.now"), onPress: () => void install() },
          ],
          { cancelable: true, onDismiss: dismiss },
        );
      } catch {
        // Store outages and devices without Play never block the app.
      } finally {
        clearTimeout(timeout);
        pending = undefined;
        if (!disposed && AppState.currentState === "active") {
          clearTimeout(timer);
          timer = setTimeout(() => void check(), HOUR);
        }
      }
    };
    let disposed = false;
    const schedule = (active: boolean) => {
      clearTimeout(timer);
      if (active) timer = setTimeout(() => void check(), 3000);
      else pending?.abort();
    };
    schedule(AppState.currentState === "active");
    const unsubscribe = followAppActive(schedule);

    return () => {
      unsubscribe();
      schedule(false);
      disposed = true;
    };
  }, [ready, t]);
}
