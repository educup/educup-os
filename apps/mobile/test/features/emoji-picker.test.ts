import { describe, expect, test } from "bun:test";
import { EMOJIS } from "@agenteschat/ui/emoji-data";
import {
  EMOJI_CELL,
  emojiLines,
  emojiLinesNear,
  emojiSectionAt,
  emojiSections,
  insertEmoji,
  RECENT_EMOJI,
  recentEmoji,
  withRecentEmoji,
} from "../../src/features/chat/emoji";

describe("the emoji last used", () => {
  test("newest first, each once, and no more than a few", () => {
    expect(withRecentEmoji(["👍", "🎉"], "🎉")).toEqual(["🎉", "👍"]);
    const many = EMOJIS.slice(0, 30).map((e) => e.emoji);
    expect(withRecentEmoji(many, "🚀")).toHaveLength(RECENT_EMOJI);
  });

  test("a stored list that can't be read is none", () => {
    expect(recentEmoji('["👍",3]')).toEqual(["👍"]);
    for (const stored of [null, "", "{", '{"a":1}']) expect(recentEmoji(stored)).toEqual([]);
  });
});

describe("the emoji in the scroll", () => {
  test("the last used lead, where there are some; every emoji is in its category", () => {
    expect(emojiSections([])[0]?.id).toBe("smileys");
    const sections = emojiSections(["🚀", "not one"]);
    expect(sections[0]).toEqual({ id: "recent", items: [expect.objectContaining({ emoji: "🚀" })] });
    expect(sections.slice(1).flatMap((s) => s.items)).toHaveLength(EMOJIS.length);
  });

  test("as many a row as fit a finger, on a 320 phone too, and only the rows near what shows are drawn", () => {
    expect(emojiLines(emojiSections([]), 288, 28).columns).toBe(6);
    const { lines, columns, height } = emojiLines(emojiSections(["🚀"]), 358, 28);
    expect(columns).toBe(8);
    expect(lines.slice(0, 3).map((l) => [l.kind, l.section, l.y])).toEqual([
      ["heading", "recent", 0],
      ["row", "recent", 28],
      ["heading", "smileys", 28 + EMOJI_CELL],
    ]);
    const last = lines.at(-1);
    expect((last?.y ?? 0) + (last?.height ?? 0)).toBe(height);
    const near = emojiLinesNear(lines, 0, 300);
    expect(near[0]).toBe(lines[0] as (typeof lines)[number]);
    expect(near.length).toBeLessThan(lines.length / 2);
    expect(emojiSectionAt(lines, 0)).toBe("recent");
    expect(emojiSectionAt(lines, 28 + EMOJI_CELL)).toBe("smileys");
    expect(emojiSectionAt([], 0)).toBeUndefined();
  });
});

test("what was picked goes in at the caret, the caret after it", () => {
  expect(insertEmoji("deploy hoje", 6, "🚀🔥")).toEqual({ text: "deploy🚀🔥 hoje", caret: 10 });
});
