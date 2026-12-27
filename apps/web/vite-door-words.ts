import { en } from "@agenteschat/i18n/en";
import { type AppLocale, SHIPPED_LOCALES } from "@agenteschat/i18n/locale";
import es from "@agenteschat/i18n/locales/es.json" with { type: "json" };
import type { Plugin } from "vite";

/**
 * The words someone meets before they are in: the sign-in's and sign-up's, and what any page can say of itself (an
 * error, no connection, the language). A language whole is 240 KB compressed, these are 20. The rest comes as someone
 * starts to sign in, and always before another page opens (src/i18n/door.ts).
 */
export const DOOR_SECTIONS = [
  ...["app", "auth", "common", "errors", "invite", "shell", "hosting", "signIns", "oauthReturn", "openOnPhone"],
  ...["sky", "presence", "empty", "contextMenu", "support"],
  ...["standing", "deleting", "planMove", "accountDeleting", "deleteAccount"],
];

/** The shipped languages as written, each from its own file: the config that loads this resolves no folder imports. */
const STRINGS: Partial<Record<AppLocale, object>> = { en, es };

/** Where index.html's inline script takes each language's file of these: empty in development, where all words load. */
export const DOOR_FILES = "/* DOOR_FILES */ {}";
const ID = /^\0?virtual:door-words\/door-([\w-]+)$/;

/** Whether a word is among them (`auth.terms`): its section is, or that part of one the sign-in says a line of. */
const DOOR_PARTS: Record<string, readonly string[]> = { settings: ["about"], linkErrors: ["action"] };
export const isDoorWord = (key: string) => {
  const [section = "", part = ""] = key.split(".");
  return DOOR_SECTIONS.includes(section) || (DOOR_PARTS[section]?.includes(part) ?? false);
};

export const doorWords = (code: AppLocale) =>
  Object.fromEntries(
    Object.entries(STRINGS[code] ?? {}).flatMap(([section, words]) => {
      if (DOOR_SECTIONS.includes(section)) return [[section, words]];
      if (!DOOR_PARTS[section] || typeof words === "string") return [];
      return [
        [section, Object.fromEntries(Object.entries(words).filter(([part]) => isDoorWord(`${section}.${part}`)))],
      ];
    }),
  );

/** `virtual:door-words/door-<language>`: those sections of one language, as a module of its own. */
export function doorWordsPlugin(): Plugin {
  let base = "/";
  return {
    name: "agentes:door-words",
    configResolved(config) {
      base = config.base;
    },
    resolveId: (id) => (ID.test(id) ? `\0${id}` : null),
    load(id) {
      const code = ID.exec(id)?.[1];
      return code ? `export default ${JSON.stringify(doorWords(code as AppLocale))};` : null;
    },
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        const files: Record<string, string> = {};
        for (const out of Object.values(ctx.bundle ?? {})) {
          const code = out.type === "chunk" && out.facadeModuleId ? ID.exec(out.facadeModuleId)?.[1] : null;
          if (code && SHIPPED_LOCALES.some((locale) => locale === code)) files[code] = base + out.fileName;
        }
        return html.replace(DOOR_FILES, JSON.stringify(files));
      },
    },
  };
}
