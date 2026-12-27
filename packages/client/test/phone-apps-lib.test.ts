import { expect, test } from "bun:test";
import { helpDocument } from "@agenteschat/i18n/help";
import { LOCALE_CODES } from "@agenteschat/i18n/locale";
import { phoneStores, phoneStoresAt } from "../src/lib/phone-apps";

test("mobile downloads always use this site's guide", () => {
  expect(phoneStores.map((s) => s.href)).toEqual(["/download?system=ios", "/download?system=android"]);
});

test("the desktop app names the site, since its page isn't the site's", () => {
  expect(phoneStoresAt("https://os.example.com").map((s) => s.href)).toEqual([
    "https://os.example.com/download?system=ios",
    "https://os.example.com/download?system=android",
  ]);
});

test("the help says where to get them, in every language, with the same links", () => {
  for (const locale of LOCALE_CODES) {
    const page = JSON.stringify(helpDocument("overview", locale));
    for (const { href } of phoneStores)
      expect({ locale, has: page.includes(`](${href})`) }).toEqual({ locale, has: true });
  }
});
