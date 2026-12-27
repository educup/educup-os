import type { LocaleStrings } from "@agenteschat/i18n/plurals";
import type { Plugin } from "vite";

/** A section's name, its keys as one list (`save,cancel,menu{open,close}`) and how many words it has. */
type Section = [name: string, keys: string, count: number];

/**
 * A language's file with its keys apart from its words: each section's keys as one list, then every text in that order.
 * Alike beside alike, it compresses to 20 KB less than the same lines as JSON, where each key stands between two texts.
 * The words are the same ones: `unpackWords` puts each back under its key.
 */
export function packWords(strings: LocaleStrings): { sections: Section[]; words: string[] } {
  const words: string[] = [];
  const keysOf = (part: LocaleStrings): string =>
    Object.entries(part)
      .map(([key, value]) => {
        if (key === "" || /[,{}]/.test(key))
          throw new Error(`A language's key can't hold a comma or a brace: "${key}"`);
        if (typeof value !== "string") return `${key}{${keysOf(value)}}`;
        words.push(value);
        return key;
      })
      .join(",");
  const sections = Object.entries(strings).map(([name, part]): Section => {
    if (typeof part === "string") throw new Error(`A language's words are all in sections: "${name}"`);
    const from = words.length;
    return [name, keysOf(part), words.length - from];
  });
  return { sections, words };
}

/**
 * Written into each language's file as it is, so reading it asks for no other: it uses nothing from outside itself. A
 * section is put together the first time it is read (`brandLocale` reads it as one of its words is asked for): an app
 * opens with the words of a few of some 230.
 */
export function unpackWords(sections: Section[], words: string[]): LocaleStrings {
  const read = (keys: string, from: number) => {
    const root: LocaleStrings = {};
    const above: LocaleStrings[] = [];
    let part = root;
    let next = from;
    // Each key and the mark after it.
    for (const [, key = "", mark] of keys.matchAll(/([^,{}]*)([,{}]|$)/g)) {
      if (mark === "{") {
        above.push(part);
        const inner: LocaleStrings = {};
        part[key] = inner;
        part = inner;
        continue;
      }
      if (key) part[key] = words[next++] as string;
      if (mark === "}") part = above.pop() as LocaleStrings;
    }
    return root;
  };
  const strings: LocaleStrings = {};
  let from = 0;
  for (const [name, keys, count] of sections) {
    const start = from;
    from += count;
    let ready: LocaleStrings | undefined;
    Object.defineProperty(strings, name, {
      enumerable: true,
      get: () => {
        ready ??= read(keys, start);
        return ready;
      },
    });
  }
  return strings;
}

export function wordsSource(words: string[]): string {
  if (words.length > 0) {
    for (const separator of ["^", "~", "\t", "\r"]) {
      if (words.some((word) => word.includes(separator))) continue;
      const joined = words.join(separator);
      // These two placeholders occur thousands of times, far apart. Only use short markers that are
      // absent from the whole stream, including the delimiter. Decode before splitting into words.
      const short = joined.length > 16384 && !/[\t\r]/.test(joined);
      const packed = short ? joined.replaceAll("{{name}}", "\t").replaceAll("{{count}}", "\r") : joined;
      // The minifier folds literal replaceAll calls back to the uncompressed string.
      const expand = short ? String.raw`.replace(/\t/g,"{{name}}").replace(/\r/g,"{{count}}")` : "";
      return `${JSON.stringify(packed)}${expand}.split(${JSON.stringify(separator)})`;
    }
  }
  return `JSON.parse(${JSON.stringify(JSON.stringify(words))})`;
}

const LANGUAGE = /\/packages\/i18n\/src\/locales\/[\w-]+\.json$/;

/** The JSON languages (`packages/i18n/src/locales/<code>.json`) of a build, packed; in development they stay as written. */
export function localeWords(): Plugin {
  return {
    name: "agentes:locale-words",
    apply: "build",
    // After Vite read the JSON: the module is JavaScript by then.
    enforce: "post",
    async transform(_code, id) {
      if (!LANGUAGE.test(id.replaceAll("\\", "/"))) return null;
      const { sections, words } = packWords(
        JSON.parse(await this.fs.readFile(id, { encoding: "utf8" })) as LocaleStrings,
      );
      const parsed = (value: unknown) => `JSON.parse(${JSON.stringify(JSON.stringify(value))})`;
      // One delimiter saves two quotes and their escapes per string. Fall back to JSON if every candidate is in use.
      const list = wordsSource(words);
      return {
        code: `${unpackWords};export default unpackWords(${parsed(sections)}, ${list});`,
        map: { mappings: "" },
      };
    },
  };
}
