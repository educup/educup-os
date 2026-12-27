import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { brandLocale } from "@agenteschat/i18n/brand-locale";
import type { LocaleStrings } from "@agenteschat/i18n/plurals";
import { packWords, unpackWords, wordsSource } from "../vite-locale-words";

const LOCALES = join(import.meta.dir, "../../../packages/i18n/src/locales");

test("every language comes back from its packed file word for word, each under its key", async () => {
  const files = readdirSync(LOCALES).filter((f) => /^[\w-]+\.json$/.test(f));
  expect(files).toContain("es.json");
  for (const file of files) {
    const strings = (await Bun.file(join(LOCALES, file)).json()) as LocaleStrings;
    const { sections, words } = packWords(strings);
    // As the browser runs it: the function's own text, with nothing around it.
    const alone = new Function(`return ${unpackWords}`)() as typeof unpackWords;
    expect(JSON.stringify(alone(sections, new Function(`return ${wordsSource(words)}`)()))).toBe(
      JSON.stringify(strings),
    );
  }
});

test("a delimiter in a translation, embedded newlines, empty strings and empty catalogs survive packing", () => {
  for (const input of [[], [""], ["", "^", "~", "\t", "\r", "a\nb"], ["foo^bar", "", "a\nb"]]) {
    expect(new Function(`return ${wordsSource(input)}`)()).toEqual(input);
  }
});

test("the production word stream expands placeholders without changing literal tabs, CRs or adjacent fields", () => {
  for (const extra of ["", "^", "~", "\t", "\r", "\t\r", "^~"]) {
    const input = ["{{name}}{{count}}".repeat(1200), extra, "", "{{other}}", "{{count}}"];
    const compiled = wordsSource(input);
    expect(new Function(`return ${compiled}`)()).toEqual(input);
    if (!extra) expect(compiled.length).toBeLessThan(7000);
  }
});

test("an empty part and an empty text stay, and a key that would break a list is refused at the build", () => {
  const odd = { s: { a: "", b: {}, c: { d: { e: "x, {y}" } }, f: "z" }, none: {}, last: { g: "w" } };
  const { sections, words } = packWords(odd);
  expect(JSON.stringify(unpackWords(sections, words))).toBe(JSON.stringify(odd));
  expect(() => packWords({ s: { "a,b": "x" } })).toThrow("a,b");
  expect(() => packWords({ alone: "x" })).toThrow("alone");
});

test("the app opens reading only the sections it shows, and every word is there when asked for", () => {
  const { sections, words } = packWords({ chat: { sent_one: "uno", sent_other: "varios" }, wiki: { title: "Wiki" } });
  const packed = unpackWords(sections, words);
  const read: string[] = [];
  const watched = Object.defineProperties(
    {} as typeof packed,
    Object.fromEntries(
      Object.keys(packed).map((key) => [
        key,
        {
          enumerable: true,
          get: () => {
            read.push(key);
            return packed[key];
          },
        },
      ]),
    ),
  );
  const strings = brandLocale("es", watched);
  expect(read).toEqual([]);
  // With what a section gets as it is prepared: the plural forms left out.
  expect(strings.chat).toEqual({ sent_one: "uno", sent_other: "varios", sent_many: "varios" });
  expect(read).toEqual(["chat"]);
  expect(strings.wiki).toEqual({ title: "Wiki" });
});
