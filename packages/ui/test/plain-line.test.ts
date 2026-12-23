import { expect, test } from "bun:test";
import { parseMarkdown, plainLine } from "../src/markdown";

/** Pieces of text that mean something to Markdown, and the words between them, in any order. */
const PIECES = [
  "word",
  "Olá, tudo bem?",
  "3 - 2",
  "a-b",
  " ",
  "  ",
  "\n",
  "\n\n",
  "\r\n",
  "\r",
  "\t",
  "\u2028",
  "- ",
  "+ ",
  "* ",
  "1. ",
  "12) ",
  "1.5",
  "-",
  "---",
  "- - -",
  "#",
  "# ",
  "**",
  "*",
  "_",
  "__",
  "~~",
  "`",
  "```",
  "```ts",
  "> ",
  ">",
  "|",
  "| a | b |",
  "|---|",
  "[",
  "]",
  "](",
  ")",
  "https://example.com/a?b=c",
  "!",
  "![",
  "[[",
  "]]",
  "<details>",
  "</summary>",
  "<",
  "\\",
  "=",
  "===",
  "•",
  "–",
  "@ada",
  ":)",
  "50%",
  "é",
  "🎉",
  "0193f2a1-0000-7000-8000-000000000001",
  "artifact 0193f2a1-0000-7000-8000-000000000001",
  "(id=",
  "deadbeef",
  "cafe",
];

test("a text without marks reads as the parser reads it: the shortcut never shows", () => {
  let seed = 7;
  const next = (n: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed % n;
  };
  let plain = 0;
  for (let i = 0; i < 40_000; i++) {
    const text = Array.from({ length: 1 + next(7) }, () => PIECES[next(PIECES.length)]).join(next(3) ? "" : " ");
    // A tag after it takes any text through the parser, and leaves no word of its own.
    const parsed = plainLine(`${text}\n\n<details>`);
    const line = plainLine(text);
    if (parseMarkdown(text).every((b) => b.type === "paragraph") && !/[`*_~[\]|<>#\\]/.test(text)) {
      plain++;
      expect({ text, line }).toEqual({ text, line: parsed });
    }
  }
  expect(plain).toBeGreaterThan(5_000);
});
