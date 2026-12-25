import { expect, test } from "bun:test";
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
