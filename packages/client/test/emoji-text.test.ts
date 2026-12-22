import { expect, test } from "bun:test";
import { loneEmojis, splitEmojis } from "../src/lib/emoji-text";

test("the emojis of a text come apart from its words", () => {
  expect(splitEmojis("sin nada")).toEqual([{ text: "sin nada" }]);
  expect(splitEmojis("hola 👋🏽 qué tal 🎉🎉")).toEqual([
    { text: "hola " },
    { text: "👋🏽", emoji: true },
    { text: " qué tal " },
    { text: "🎉🎉", emoji: true },
  ]);
  expect(splitEmojis("")).toEqual([{ text: "" }]);
});

test("digits, signs and text symbols are words", () => {
  for (const text of ["Son 3 de 10 # y *", "© 2026 Marca™", "a → b ✓"]) expect(splitEmojis(text)).toEqual([{ text }]);
});

test("a message of one to three emojis counts them, however each is made", () => {
  expect(loneEmojis("👍")).toBe(1);
  expect(loneEmojis("❤️")).toBe(1);
  expect(loneEmojis("👨‍👩‍👧‍👦")).toBe(1);
  expect(loneEmojis("🇨🇺🇪🇸")).toBe(2);
  expect(loneEmojis(" 🎉 👏🏽\n1️⃣ ")).toBe(3);
  expect(loneEmojis("🏴󠁧󠁢󠁥󠁮󠁧󠁿")).toBe(1);
});

test("a fourth emoji, a word or nothing at all is a message like any other", () => {
  for (const body of ["🎉🎉🎉🎉", "👍 ok", "123", "", "   ", "👍.", "🎉".repeat(500)]) expect(loneEmojis(body)).toBe(0);
});
