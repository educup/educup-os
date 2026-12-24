import { brandStrings } from "@agenteschat/i18n/brand";
import { brandLocale } from "@agenteschat/i18n/brand-locale";
import {
  type AppLocale,
  appLocale,
  DEFAULT_LOCALE,
  FALLBACK_LOCALE,
  type LocaleCatalog,
  localeEntry,
  readyLocales,
  resolveLocale,
} from "@agenteschat/i18n/locale";
import type { LocaleStrings } from "@agenteschat/i18n/plurals";
import { deepMerge } from "@agenteschat/i18n/tree";
import type { Platform } from "../control/platform";
import type { DesktopTranslations } from "./keys.en";

export type { AppLocale };
export { DEFAULT_LOCALE };

/** This computer's choice in Preferences (`agentes.desktop.locale`, shared by every window): a code or "auto". */
export const LOCALE_PREF = "locale";

/** The languages people can pick, each by its own name. */
export const locales = readyLocales().map((l) => ({ code: l.code, label: l.native }));

/** The system's first supported language, or the fork default. */
export function pickLocale(tags: readonly (string | null | undefined)[]): AppLocale {
  return appLocale(tags) ?? DEFAULT_LOCALE;
}

export function detectedLocale(): AppLocale {
  if (typeof navigator === "undefined") return DEFAULT_LOCALE;
  return pickLocale(navigator.languages?.length ? navigator.languages : [navigator.language]);
}

/** The language picked in Preferences, else the system's. */
export function systemLocale(): AppLocale {
  try {
    const raw = localStorage.getItem(`agentes.desktop.${LOCALE_PREF}`);
    const choice = raw ? JSON.parse(raw) : null;
    if (typeof choice === "string" && choice !== "auto") return resolveLocale(choice);
  } catch {
    // No storage: the system's language.
  }
  return detectedLocale();
}

/** Each language's desktop strings as their own download. */
export const desktopLoaders: LocaleCatalog<() => Promise<LocaleStrings>> = {
  en: () => import("./keys.en").then((m) => m.desktopEn),
  es: () => import("./locales/es.json").then((m) => m.default),
};

/** Dynamic imports cache the module. A failed request can be retried on a later language change. */
export function loadDesktopLocale(lng: AppLocale): Promise<LocaleStrings> {
  const code = resolveLocale(lng);
  return localeEntry(desktopLoaders, code)().then((strings) => brandLocale(code, strings));
}

/** Loads one language's desktop strings with English fallback (used by cover.html without i18next or React). */
export async function loadDesktopStrings(lng: AppLocale): Promise<DesktopTranslations> {
  const code = resolveLocale(lng);
  const [en, own] = await Promise.all([
    localeEntry(desktopLoaders, FALLBACK_LOCALE)(),
    code === FALLBACK_LOCALE ? null : localeEntry(desktopLoaders, code)().catch(() => null),
  ]);
  return brandStrings((own ? deepMerge(en, own) : en) as DesktopTranslations);
}

/** Device name (`Mac`, `PC`, `computer`) resolved from already-loaded desktop strings. */
export function deviceNameFrom(strings: LocaleStrings, en: DesktopTranslations, platform: Platform): string {
  const device = (strings as Partial<DesktopTranslations>).device;
  return device?.[platform] ?? en.device[platform];
}
