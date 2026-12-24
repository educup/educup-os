import { loadStrings } from "@agenteschat/i18n/load";
import {
  type AppLocale,
  activeLocaleCodes,
  FALLBACK_LOCALE,
  localeEntry,
  resolveLocale,
} from "@agenteschat/i18n/locale";
import i18next, { type i18n as I18n, type InitOptions } from "i18next";
import { initReactI18next } from "react-i18next";
import type { Platform } from "../control/platform";
import { writePref } from "../prefs";
import type { DesktopTranslations } from "./keys.en";
import { deviceNameFrom, loadDesktopLocale, SITE_LOCALE_PREF, systemLocale } from "./strings";

export {
  type AppLocale,
  autoLocale,
  DEFAULT_LOCALE,
  detectedLocale,
  LOCALE_PREF,
  loadDesktopLocale,
  loadDesktopStrings,
  locales,
  pickLocale,
  SITE_LOCALE_PREF,
  systemLocale,
} from "./strings";

const options = (lng: AppLocale, device: string): InitOptions => ({
  lng,
  fallbackLng: FALLBACK_LOCALE,
  supportedLngs: activeLocaleCodes,
  load: "currentOnly",
  interpolation: { escapeValue: false, defaultVariables: { device } },
  initAsync: false,
  returnNull: false,
});

const bundleFor = async (lng: AppLocale) => {
  const [shared, desktop] = await Promise.all([localeEntry(loadStrings, lng)(), loadDesktopLocale(lng)]);
  return {
    bundle: { ...shared, desktop },
    desktop,
  };
};

/** The app's instance with only `lng` and English (every key's fallback) loaded; English if `lng` can't load. */
export async function loadDesktopI18n(lng: AppLocale, platform: Platform): Promise<I18n> {
  lng = resolveLocale(lng);
  const [en, own] = await Promise.all([
    bundleFor(FALLBACK_LOCALE),
    lng === FALLBACK_LOCALE ? null : bundleFor(lng).catch(() => null),
  ]);
  const use = own ? lng : FALLBACK_LOCALE;
  const device = deviceNameFrom(own ? own.desktop : en.desktop, en.desktop as DesktopTranslations, platform);
  const instance = i18next.createInstance();
  void instance.use(initReactI18next).init({
    ...options(use, device),
    resources: {
      [FALLBACK_LOCALE]: { translation: en.bundle },
      ...(own ? { [lng]: { translation: own.bundle } } : {}),
    },
  });
  return instance;
}

/** The language picked last (a slower download of an earlier pick must not win). */
const wanted = new WeakMap<I18n, AppLocale>();

/** Shows `instance` in `lng`, with `{{device}}` in that language's words. */
export function switchDesktopLocale(instance: I18n, lng: AppLocale, platform: Platform) {
  lng = resolveLocale(lng);
  wanted.set(instance, lng);
  const apply = (device: string) => {
    if (wanted.get(instance) !== lng) return;
    const interpolation = instance.options.interpolation;
    if (interpolation) interpolation.defaultVariables = { device };
    void instance.changeLanguage(lng);
    // Typed here: the words' own tests read this file without a page.
    const page = (globalThis as { document?: { documentElement: { lang: string } } }).document;
    if (page) page.documentElement.lang = lng;
  };
  if (instance.hasResourceBundle(lng, "translation")) {
    void Promise.all([loadDesktopLocale(FALLBACK_LOCALE), loadDesktopLocale(lng)])
      .then(([en, own]) => apply(deviceNameFrom(own, en as DesktopTranslations, platform)))
      .catch(() => {});
    return;
  }
  void Promise.all([loadDesktopLocale(FALLBACK_LOCALE), bundleFor(lng)])
    .then(([en, loaded]) => {
      instance.addResourceBundle(lng, "translation", loaded.bundle);
      apply(deviceNameFrom(loaded.desktop, en as DesktopTranslations, platform));
    })
    .catch(() => {});
}

/**
 * The language the site says it shows (`this_mac` `locale`), kept for every window of the app: the others hear it
 * through `storage`, and `instance`, this window's, changes here, each only while no language is picked in settings.
 */
export function keepSiteLocale(instance: I18n, locale: AppLocale, platform: Platform) {
  writePref(SITE_LOCALE_PREF, locale);
  const now = systemLocale();
  if (instance.language !== now) switchDesktopLocale(instance, now, platform);
}
