import { afterEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { STRINGS } from "@agenteschat/i18n";
import { SHIPPED_LOCALES } from "@agenteschat/i18n/locale";
import { DOOR_FILES, doorWords, isDoorWord } from "../vite-door-words";
import { LOCALE_FILES } from "../vite-locale-preload";
import { OPENING_FILES } from "../vite-opening-chunks";

mock.module("virtual:door-words/door-en", () => ({ default: doorWords("en") }));
mock.module("virtual:door-words/door-es", () => ({ default: doorWords("es") }));
const { loadI18n } = await import("../src/i18n");
const { FAILED_FOR_MS, heldAtTheDoor, isDoor, openTheDoor, restOfWords } = await import("../src/i18n/door");

const ROOT = join(import.meta.dir, "..");

/** What index.html does at this address, in this browser. */
function opened(href: string, env: { lastOrg?: string; desktop?: boolean; unknownHost?: boolean } = {}) {
  const html = readFileSync(join(ROOT, "index.html"), "utf8")
    .replace(DOOR_FILES, JSON.stringify({ en: "/assets/door-en.js" }))
    .replace(LOCALE_FILES, JSON.stringify({ en: "/assets/en.js" }))
    .replace(OPENING_FILES, JSON.stringify({ shell: ["/assets/shell.js"], chat: ["/assets/chat.js"] }));
  const doc = new DOMParser().parseFromString(html, "text/html");
  if (env.unknownHost) doc.documentElement.setAttribute("data-unknown-host", "");
  const url = new URL(href, "https://app.example.com");
  const window: { __agentesDoor?: boolean; __agentesAhead?: () => void; __agentesDesktop?: object } = env.desktop
    ? { __agentesDesktop: {} }
    : {};
  const globals = {
    window,
    document: doc,
    location: { href: url.href, pathname: url.pathname, search: url.search, reload: () => {} },
    navigator: { languages: ["en"], language: "en" },
    localStorage: { getItem: (key: string) => (key === "agentes.lastOrg" ? (env.lastOrg ?? null) : null) },
    sessionStorage: { getItem: () => null, setItem: () => {} },
    matchMedia: () => ({ matches: false }),
    addEventListener: () => {},
    fetch: () => Promise.resolve(new Response()),
  };
  for (const script of doc.querySelectorAll("script:not([src])"))
    new Function(...Object.keys(globals), script.textContent ?? "")(...Object.values(globals));
  const files = () => [...doc.querySelectorAll('link[rel="modulepreload"]')].map((l) => l.getAttribute("href"));
  return { window, files };
}

describe("someone new at the sign-in gets its words alone", () => {
  test("index.html asks for them there, and for the whole language anywhere else", () => {
    for (const href of ["/", "/login", "/signup", "/login?redirect=%2Forg%2Fo1", "/signup?email=a%40b.c&access=x"]) {
      const page = opened(href);
      expect({ href, files: page.files() }).toEqual({ href, files: ["/assets/door-en.js"] });
      expect(page.window.__agentesDoor).toBe(true);
    }
    for (const href of [
      "/login?error=x",
      "/login?add=1",
      "/login?with=google",
      "/reset-password",
      "/invite/x",
      "/loginx",
    ])
      expect({ href, files: opened(href).files() }).toEqual({ href, files: ["/assets/en.js"] });
    expect(opened("/login", { lastOrg: "o1" }).files()).toEqual(["/assets/en.js"]);
    expect(opened("/login", { desktop: true }).files()).toEqual(["/assets/en.js"]);
    expect(opened("/login", { unknownHost: true }).files()).toEqual(["/assets/en.js"]);
    expect(opened("/org/o1/home").window.__agentesDoor).toBeUndefined();
  });

  test("the workspace's files are asked for once someone is signing in", () => {
    const page = opened("/login");
    page.window.__agentesAhead?.();
    expect(page.files()).toEqual(["/assets/door-en.js", "/assets/shell.js"]);
  });

  test("every language has the same sections of them, a small part of its words", () => {
    const sections = Object.keys(doorWords("en")).sort();
    expect(sections).toContain("auth");
    for (const code of SHIPPED_LOCALES) {
      const words = doorWords(code);
      expect({ code, sections: Object.keys(words).sort() }).toEqual({ code, sections });
      expect(JSON.stringify(words).length).toBeLessThan(JSON.stringify(STRINGS[code]).length / 6);
    }
  });

  test("they hold every word the sign-in's own files say", () => {
    const at = (key: string) =>
      key
        .split(".")
        .reduce<unknown>((n, k) => (n && typeof n === "object" ? (n as Record<string, unknown>)[k] : n), STRINGS.en);
    for (const file of [
      ...["pages/AuthPage.tsx", "components/AuthLayout.tsx", "components/LanguageSelect.tsx"],
      ...["components/SocialButtons.tsx", "components/HostingChoice.tsx", "components/SourceCodeLink.tsx"],
      ...["components/ErrorScreen.tsx", "components/DesktopMenus.tsx", "routes/__root.tsx", "main.tsx"],
    ]) {
      const code = readFileSync(join(ROOT, "src", file), "utf8");
      const keys = [...code.matchAll(/["'`]([a-z]\w*(?:\.\w+)+)(?=["'`]|\.\$\{)/gi)].map((m) => m[1] ?? "");
      const said = keys.filter((key) => at(key) !== undefined || at(`${key}_other`) !== undefined);
      const beyond = said.filter((key) => !isDoorWord(key));
      expect({ file, beyond }).toEqual({ file, beyond: [] });
    }
  });
});

describe("the rest of the words", () => {
  afterEach(async () => {
    delete window.__agentesDoor;
    delete window.__agentesAhead;
    await restOfWords();
  });

  test("come before another page opens, once, and what is on screen hears of them", async () => {
    window.__agentesDoor = true;
    const i18n = await loadI18n("en");
    expect(i18n.t("auth.termsBefore")).not.toBe("auth.termsBefore");
    expect(i18n.exists("routines.neverRan")).toBe(false);
    let added = 0;
    i18n.store.on("added", () => added++);
    const both = [restOfWords(), restOfWords()];
    expect(both[0]).toBe(both[1] as Promise<void>);
    await both[0];
    expect(added).toBe(1);
    expect(i18n.exists("routines.neverRan")).toBe(true);
    expect(restOfWords()).toBeUndefined();
  });

  test("come with the first key or press, and with a word that was missing", async () => {
    window.__agentesDoor = true;
    let ahead = 0;
    window.__agentesAhead = () => ahead++;
    let i18n = await loadI18n("en");
    openTheDoor(document.body);
    expect(i18n.exists("routines.neverRan")).toBe(false);
    document.body.dispatchEvent(new Event("pointerdown"));
    document.body.dispatchEvent(new Event("keydown"));
    expect(ahead).toBe(1);
    await restOfWords();
    expect(i18n.exists("routines.neverRan")).toBe(true);

    i18n = await loadI18n("en");
    i18n.t("routines.neverRan");
    await restOfWords();
    expect(i18n.t("routines.neverRan")).not.toBe("routines.neverRan");
  });

  test("that did not come are asked for again; a language whole never waits", async () => {
    const i18n = await loadI18n("en");
    expect(restOfWords()).toBeUndefined();
    let tries = 0;
    heldAtTheDoor(i18n, ["en"], async () => {
      if (tries++ === 0) throw new Error("offline");
      return { routines: { neverRan: "Never" } };
    });
    await expect(restOfWords()).rejects.toThrow("offline");
    await expect(restOfWords()).rejects.toThrow("offline");
    expect(tries).toBe(1);
    await Bun.sleep(FAILED_FOR_MS + 50);
    await restOfWords();
    expect(i18n.t("routines.neverRan")).toBe("Never");
  });

  test("the pages they are held for", () => {
    for (const path of ["/", "/login", "/signup", "/login/"])
      expect({ path, door: isDoor(path) }).toEqual({ path, door: true });
    for (const path of ["/org/o1", "/onboarding", "/login/x", "/reset-password"])
      expect({ path, door: isDoor(path) }).toEqual({ path, door: false });
  });
});
