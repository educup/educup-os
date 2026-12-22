import { expect, test } from "bun:test";
import { CHAT_TEXT, emojiSizeOf, loneEmojiText } from "../../src/features/chat/logic";

test("an emoji among the words is larger than them and fits their line, at every text size", () => {
  for (const text of Object.values(CHAT_TEXT)) {
    expect(emojiSizeOf(text)).toBeGreaterThan(text.fontSize);
    expect(emojiSizeOf(text)).toBeLessThan(text.lineHeight);
  }
});

test("a message of only emojis draws them larger the fewer they are, each in a line it fits", () => {
  for (const text of Object.values(CHAT_TEXT)) {
    const sizes = ([1, 2, 3] as const).map((n) => loneEmojiText(text, n));
    expect(sizes.map((s) => s.fontSize)).toEqual(sizes.map((s) => s.fontSize).sort((a, b) => b - a));
    for (const s of sizes) {
      expect(s.fontSize).toBeGreaterThan(emojiSizeOf(text));
      expect(s.lineHeight).toBeGreaterThan(s.fontSize);
    }
  }
});
