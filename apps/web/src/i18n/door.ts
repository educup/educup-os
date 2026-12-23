import { brandLocale } from "@agenteschat/i18n/brand-locale";
import { loadStrings } from "@agenteschat/i18n/load";
import { type AppLocale, type LocaleCatalog, localeEntry } from "@agenteschat/i18n/locale";
import type { LocaleStrings } from "@agenteschat/i18n/plurals";
import type { i18n as I18n } from "i18next";

/**
 * Someone new to this browser opens the sign-in with its own words alone (vite-door-words.ts), 220 KB less on their way
 * to one field and a button. index.html decides it, as it asks for the file (`__agentesDoor`).
 */
const doorStrings: LocaleCatalog<() => Promise<{ default: LocaleStrings }>> = {
  en: () => import("virtual:door-words/door-en"),
  es: () => import("virtual:door-words/door-es"),
};

export const atTheDoor = () => typeof window !== "undefined" && window.__agentesDoor === true;

export const loadDoorStrings = (code: AppLocale): Promise<LocaleStrings> =>
  localeEntry(doorStrings, code)().then((m) => brandLocale(code, m.default));

/** How long words that did not come stay so: asked again at once, a screen waiting offline would ask without end. */
export const FAILED_FOR_MS = 1_000;

let rest: (() => Promise<void>) | null = null;
let coming: Promise<void> | null = null;

/** Notes that `instance` holds only the door's words of `codes`: `restOfWords` brings the others. */
export function heldAtTheDoor(
  instance: I18n,
  codes: readonly AppLocale[],
  load: (code: AppLocale) => Promise<LocaleStrings> = (code) => localeEntry(loadStrings, code)(),
) {
  rest = async () => {
    const whole = await Promise.all(codes.map(load));
    codes.forEach((code, i) => {
      // Set as they are, not through `addResourceBundle`, which copies and so prepares all 230 sections at once.
      instance.store.data[code] = { translation: whole[i] ?? {} };
      (instance.store as unknown as { emit(event: "added", lng: string, ns: string): void }).emit(
        "added",
        code,
        "translation",
      );
    });
    rest = null;
  };
  // A word nobody foresaw here: the rest comes, and what is on screen is drawn again with it.
  instance.on("missingKey", () => void restOfWords()?.catch(() => undefined));
}

/**
 * The language whole, for whatever is not the sign-in (`WholeWords`): undefined once it is here. Asked for by several,
 * it downloads once; one that failed stays failed for a moment, for the screen that waited to say so, and is then asked
 * for again.
 */
export function restOfWords(): Promise<void> | undefined {
  if (!rest) return undefined;
  if (!coming) {
    const asked = rest();
    coming = asked;
    asked.then(
      () => {
        coming = null;
      },
      () =>
        setTimeout(() => {
          if (coming === asked) coming = null;
        }, FAILED_FOR_MS),
    );
  }
  return coming;
}

/** Where the door's words are enough: the sign-in, the sign-up, and `/`, which only leads somewhere. */
export const isDoor = (pathname: string) => /^\/(?:login\/?|signup\/?)?$/.test(pathname);

/** Someone is signing in (a key, a press): the words of what comes next, and the workspace's own files. */
export function openTheDoor(target: EventTarget = window) {
  if (!rest) return;
  const signals = ["keydown", "pointerdown"] as const;
  const go = () => {
    for (const signal of signals) target.removeEventListener(signal, go, true);
    void restOfWords()?.catch(() => undefined);
    window.__agentesAhead?.();
  };
  for (const signal of signals) target.addEventListener(signal, go, { capture: true, passive: true });
}
