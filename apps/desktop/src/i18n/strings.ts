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

/**
 * The language the person reads the site in, as the site last said it (`this_mac` `locale`, main_window.rs): the app's
 * own windows follow it, like the account's, until a language is picked in the app's settings.
 */
export const SITE_LOCALE_PREF = "siteLocale";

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

/** One of the app's languages kept under `agentes.desktop.<pref>`, if one is. */
function storedLocale(pref: string): AppLocale | null {
  try {
    const raw = localStorage.getItem(`agentes.desktop.${pref}`);
    const choice = raw ? JSON.parse(raw) : null;
    return typeof choice === "string" && choice !== "auto" ? resolveLocale(choice) : null;
  } catch {
    // No storage: none.
    return null;
  }
}

/** With no language picked: the one the person reads the site in, else the system's. */
export function autoLocale(): AppLocale {
  return storedLocale(SITE_LOCALE_PREF) ?? detectedLocale();
}

/** The language picked in Preferences, else the site's, else the system's. */
export function systemLocale(): AppLocale {
  return storedLocale(LOCALE_PREF) ?? autoLocale();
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
