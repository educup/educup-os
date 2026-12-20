import { afterAll, beforeAll, expect, test } from "bun:test";
import { resources } from "@agenteschat/i18n";
import { LOCALES } from "@agenteschat/i18n/locale";
import i18next, { type TFunction } from "i18next";
import { delegateUndoLine } from "../src/lib/approval-words";
import { nthText } from "../src/lib/computer-queue";
import { dueLabel, ordinalText, relativeDay, relativeTime, toYmd } from "../src/lib/format";

const tFor = (lng: string) => {
  const instance = i18next.createInstance();
  void instance.init({ lng, fallbackLng: "en", resources, initAsync: false });
  return instance.t.bind(instance) as TFunction;
};

const NativeRtf = Intl.RelativeTimeFormat;
const NativePlural = Intl.PluralRules;
const native = LOCALES.map((l) => [-1, 0, 1].map((n) => new NativeRtf(l.intl, { numeric: "auto" }).format(n, "day")));

// The phone's Hermes has only Collator, DateTimeFormat and NumberFormat.
beforeAll(() => {
  Reflect.deleteProperty(Intl, "RelativeTimeFormat");
  Reflect.deleteProperty(Intl, "PluralRules");
});
afterAll(() => {
  Object.assign(Intl, { RelativeTimeFormat: NativeRtf, PluralRules: NativePlural });
});

test("without Intl.RelativeTimeFormat, yesterday/today/tomorrow match Intl's own words in every language, by code or Intl tag", () => {
  expect(typeof Intl.RelativeTimeFormat).toBe("undefined");
  LOCALES.forEach((l, i) => {
    expect([-1, 0, 1].map((n) => relativeDay(l.code, n as -1 | 0 | 1))).toEqual(native[i] as string[]);
    expect(relativeDay(l.intl, 0)).toBe(native[i]?.[1] as string);
  });
});

test("the board's due label, relative time and the undo line still read without it", () => {
  const now = new Date();
  expect(dueLabel(tFor("pt-BR"), "pt-BR", toYmd(now), now)).toBe("hoje");
  const yesterday = new Date(now.getTime() - 86_400_000);
  expect(relativeTime(tFor("en"), "en-US", yesterday.toISOString(), now)).toBe("yesterday");
  const tomorrow = new Date(now.getTime() + 86_400_000).toISOString();
  expect(delegateUndoLine(tFor("pt-BR"), "pt-BR", { undoUntil: tomorrow } as never, "Triagem")).toContain("amanhã, ");
});

test("without Intl.PluralRules, ordinals follow each language's rule", () => {
  expect(typeof Intl.PluralRules).toBe("undefined");
  // ICU versions can select different categories for identical text (Spanish 1.º).
  const positions = [1, 2, 3, 4, 8, 11, 12, 13, 21, 22, 23, 101, 111, 113];
  for (const { code, intl } of LOCALES) {
    const t = tFor(code);
    const rules = new NativePlural(intl, { type: "ordinal" });
    for (const key of ["queue.nth", "recurrence.nth"] as const) {
      const expected = positions.map((n) => {
        const form = rules.select(n);
        return t(`${key}.${form === "many" || form === "zero" ? "other" : form}`, { n });
      });
      expect(
        positions.map((n) => ordinalText(t, intl, key, n)),
        `${code} ${key}`,
      ).toEqual(expected);
    }
  }
  const es = tFor("es");
  expect([1, 3, 11, 13, 21].map((n) => nthText(es, "es", n))).toEqual(["1.º", "3.º", "11.º", "13.º", "21.º"]);
  expect([1, 2, 3, 11, 22].map((n) => nthText(tFor("en"), "en", n))).toEqual(["1st", "2nd", "3rd", "11th", "22nd"]);
});
