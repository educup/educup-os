import { expect, test } from "bun:test";
import { detectPhone, phoneStores } from "@/lib/phone-apps";

test("mobile downloads always use this site's guide", () => {
  expect(phoneStores.map((s) => s.href)).toEqual(["/download?system=ios", "/download?system=android"]);
});
test("tablet detection distinguishes iPad desktop mode from a Mac", () => {
  expect(detectPhone("Macintosh", 5)).toBe("ios");
  expect(detectPhone("Macintosh", 0)).toBeUndefined();
  expect(detectPhone("Linux Android", 1)).toBe("android");
  expect(detectPhone("iPhone", 1)).toBe("ios");
});
