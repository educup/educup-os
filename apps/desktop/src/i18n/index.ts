import { resources as shared } from "@agenteschat/i18n";
import { brandStrings } from "@agenteschat/i18n/brand";
import { brandLocale } from "@agenteschat/i18n/brand-locale";
import {
  type AppLocale,
  activeLocaleCodes,
  FALLBACK_LOCALE,
  isAppLocale,
  type LocaleCatalog,
  localeEntry,
  resolveLocale,
} from "@agenteschat/i18n/locale";
import type { LocaleStrings } from "@agenteschat/i18n/plurals";
import { deepMerge } from "@agenteschat/i18n/tree";
import i18next, { type i18n as I18n, type InitOptions } from "i18next";
import { initReactI18next } from "react-i18next";
import type { Platform } from "../control/platform";
import { type DesktopTranslations, desktopEn } from "./keys.en";
import es from "./locales/es.json";
import { systemLocale } from "./strings";

export {
  type AppLocale,
  autoLocale,
  DEFAULT_LOCALE,
  detectedLocale,
  keepSiteLocale,
  LOCALE_PREF,
  loadDesktopI18n,
  loadDesktopLocale,
  loadDesktopStrings,
  locales,
  pickLocale,
  SITE_LOCALE_PREF,
  switchDesktopLocale,
  systemLocale,
} from "./runtime";

// All desktop strings loaded synchronously (tests, stories and tooling). Production webviews import `./runtime` or
// `./strings` so each locale loads on demand in its own chunk.
export const DESKTOP_STRINGS: LocaleCatalog<LocaleStrings> = {
  en: desktopEn,
  es,
};

/** A language's desktop strings with English under every key it lacks (tests and stories). */
export const desktopStrings = (lng: AppLocale): DesktopTranslations =>
  brandStrings(deepMerge(desktopEn, localeEntry(DESKTOP_STRINGS, resolveLocale(lng))));

/**
 * The shared resources (locale → namespace → strings) with the app's own strings under `desktop`
 * in every namespace, so `t("desktop.tray.now")` works next to the shared keys.
 */
export function withDesktopKeys(resources: Record<string, Record<string, object>>) {
  const out: Record<string, Record<string, Record<string, unknown>>> = {};
  for (const [locale, namespaces] of Object.entries(resources)) {
    const desktop = isAppLocale(locale)
      ? brandLocale(resolveLocale(locale), localeEntry(DESKTOP_STRINGS, resolveLocale(locale)))
      : {};
    const merged: Record<string, Record<string, unknown>> = {};
    for (const [ns, strings] of Object.entries(namespaces)) merged[ns] = { ...(strings as object), desktop };
    out[locale] = merged;
  }
  return out;
}

/** This computer's name in `lng` ("Mac", "PC", "computador"). */
export const deviceName = (lng: AppLocale, platform: Platform) => desktopStrings(lng).device[platform];

/** `{{device}}` is filled in for every string, so callers never pass it. */
const options = (lng: AppLocale, platform: Platform): InitOptions => ({
  lng,
  fallbackLng: FALLBACK_LOCALE,
  supportedLngs: activeLocaleCodes,
  load: "currentOnly",
  interpolation: { escapeValue: false, defaultVariables: { device: deviceName(lng, platform) } },
  initAsync: false,
  returnNull: false,
});

/** An instance with every language loaded at once (tests). */
export function createDesktopI18n(lng: AppLocale = systemLocale(), platform: Platform = "mac"): I18n {
  const instance = i18next.createInstance();
  void instance.use(initReactI18next).init({ ...options(lng, platform), resources: withDesktopKeys(shared) });
  return instance;
}
