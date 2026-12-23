import { brandStrings } from "./brand";
import type { AppLocale } from "./locale";
import { fillPluralGaps, type LocaleStrings } from "./plurals";

/**
 * Prepare the same translation tree for eager resources and one-language downloads: the brand's name and the plural
 * forms left out. Each section (`chat`, `settings`) is prepared the first time one of its words is asked for: a language
 * has some 25,000 lines, and an app opens with the words of a few sections.
 */
export function brandLocale(code: AppLocale, strings: LocaleStrings): LocaleStrings {
  const prepare = (part: LocaleStrings) => brandStrings(fillPluralGaps(code, part));
  const own: LocaleStrings = {};
  const sections: [string, LocaleStrings][] = [];
  for (const [key, value] of Object.entries(strings)) {
    if (typeof value === "string") own[key] = value;
    else sections.push([key, value]);
  }
  const out = { ...prepare(own) };
  for (const [key, section] of sections) {
    const settle = (value: unknown) =>
      Object.defineProperty(out, key, { value, configurable: true, enumerable: true, writable: true });
    Object.defineProperty(out, key, {
      configurable: true,
      enumerable: true,
      get: () => {
        const ready = prepare(section);
        settle(ready);
        return ready;
      },
      // Words added to it later replace the section, as in any object.
      set: settle,
    });
  }
  return out;
}
