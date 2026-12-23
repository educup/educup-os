import { expect, test } from "bun:test";
import { excerptOfStart, plainExcerpt } from "../src/wiki";

/** A list makes each page's excerpt from its start: always the one its whole text gives, or none. */

let seed = 7;
const next = (n: number) => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed % n;
};
const PIECES = [
  "word ",
  "longer words here ",
  "\n",
  "\n\n",
  "# Title\n",
  "# Title",
  "#  Title  \n \n",
  "# Titles\n",
  "## Part\n",
  "- item\n",
  "1. one\n",
  "- [ ] to do\n",
  "> said\n",
  "> [!note] Mind\n",
  "[[Page]] ",
  "[[folder/Page#part|label]] ",
  "![[picture.png]] ",
  "[a link](https://example.com/a) ",
  "[a link\nover lines](https://example.com) ",
  "[",
  "]",
  "](",
  ")",
  "[[",
  "]]",
  "**bold** ",
  "`code` ",
  "| a | b |\n",
  "```\ncode [ ] ( )\n```\n",
  "```",
  "---\n",
  "áéí 🎉 ",
  "        ",
];
const page = (pieces: number, plain: boolean) => {
  let text = "";
  for (let i = 0; i < pieces; i++) text += PIECES[plain ? next(20) : next(PIECES.length)];
  return text;
};

test("the start of a page gives the same excerpt as all of it, or says it can't tell", () => {
  let told = 0;
  for (let i = 0; i < 60_000; i++) {
    const text = page(60 + next(160), i % 4 !== 0);
    const cut = 300 + next(700);
    if (text.length <= cut) continue;
    const max = 40 + next(80);
    const said = excerptOfStart(text.slice(0, cut), "Title", max);
    if (said === null) continue;
    told++;
    if (said !== plainExcerpt(text, "Title", max)) throw new Error(JSON.stringify({ text, cut, max, said }));
  }
  // Most ordinary pages are settled by their start.
  expect(told).toBeGreaterThan(5_000);
});

/** As it was written first, every mark looked for in every text. */
function everyMark(body: string, title: string, max: number) {
  const text = body
    .replace(/^---\n[\s\S]*?\n---\n?/, "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(new RegExp(`^#\\s+${title}\\s*$`, "m"), "")
    .replace(/!\[\[[^\]\n]*\]\]/g, " ")
    .replace(/\[\[([^\]|\n]+)\|([^\]\n]+)\]\]/g, "$2")
    .replace(/\[\[([^\]\n]+)\]\]/g, (_, t: string) => t.split("#")[0]?.split("/").pop() ?? t)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^\s*>\s*\[![\w-]+\][+-]?\s*/gm, "")
    .replace(/^\s*(#{1,6}|>|[-*+]\s+\[[ xX]\]|[-*+]|\d+[.)])\s*/gm, "")
    .replace(/[*_`~|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max).replace(/\s+\S*$/, "")}…` : text;
}

test("a mark is skipped only where it can't be", () => {
  for (let i = 0; i < 40_000; i++) {
    const text = page(1 + next(40), i % 2 === 0);
    const max = 30 + next(200);
    if (plainExcerpt(text, "Title", max) !== everyMark(text, "Title", max))
      throw new Error(JSON.stringify({ text, max }));
  }
});
