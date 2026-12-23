import { expect, test } from "bun:test";
import i18next from "i18next";
import { brandStrings } from "../src/brand";
import { brandLocale } from "../src/brand-locale";
import { STRINGS } from "../src/index";
import { type AppLocale, LOCALE_CODES } from "../src/locale";
import { fillPluralGaps, type LocaleStrings } from "../src/plurals";

test.each(LOCALE_CODES)("%s prepared by section holds the same words as prepared whole", (code) => {
  const raw = STRINGS[code] ?? {};
  const whole = brandStrings(fillPluralGaps(code, raw));
  expect(brandLocale(code, raw)).toEqual(whole);
  expect(JSON.parse(JSON.stringify(brandLocale(code, raw)))).toEqual(JSON.parse(JSON.stringify(whole)));
});

test("a section is prepared the first time one of its words is asked for, once, and can still be added to", () => {
  const read: string[] = [];
  const watched = (name: string, words: LocaleStrings) =>
    new Proxy(words, {
      ownKeys(target) {
        read.push(name);
        return Reflect.ownKeys(target);
      },
    });
  const raw = {
    name: "agentes.chat",
    chat: watched("chat", { people_one: "{{count}} pessoa", people_other: "{{count}} pessoas" }),
    settings: watched("settings", { title: "Ajustes" }),
    tools: watched("tools", { one: "Um" }),
  };
  const strings = brandLocale("pt-BR" as AppLocale, raw);
  expect(read).toEqual([]);
  const instance = i18next.createInstance();
  void instance.init({ lng: "pt-BR", resources: { "pt-BR": { translation: strings } }, initAsync: false });
  const t = instance.t as unknown as (key: string, values?: object) => string;
  expect(t("name")).not.toContain("agentes.chat");
  expect(read).toEqual([]);
  expect([t("chat.people", { count: 0 }), t("chat.people", { count: 1 })]).toEqual(["0 pessoas", "1 pessoa"]);
  const asked = [...read];
  expect(new Set(asked)).toEqual(new Set(["chat"]));
  t("chat.people", { count: 5 });
  expect(read).toEqual(asked);
  // What a connector's own words do, deep in a section that nobody read yet.
  instance.addResourceBundle("pt-BR", "translation", { tools: { two: "Dois" } }, true, true);
  expect([t("tools.one"), t("tools.two")]).toEqual(["Um", "Dois"]);
  expect(read).not.toContain("settings");
});
