import { describe, expect, test } from "bun:test";
import { parseBlocks } from "../../src/features/chat/logic";
import { litBlocks, passageAim } from "../../src/features/chat/passage-lit";

/** The lit words of each block, by its place in the message. */
const lit = (body: string, passage: string) => {
  const found = litBlocks(parseBlocks(body), passage);
  if (!found) return null;
  return [...found.runs].map(([block, runs]) => [
    block,
    runs
      .map((r) => {
        const text = r.inline.map((s) => s.text).join("");
        return r.lit ? `[${text}]` : text;
      })
      .join(""),
  ]);
};

describe("a quoted passage lit in its original", () => {
  test("exactly its words, with the rest of the block as it was", () => {
    expect(lit("Rodar a **migração** de preços na sexta.", "migração de preços")).toEqual([
      [0, "Rodar a [migração de preços] na sexta."],
    ]);
  });

  test("over several blocks and a list's items, without the marks the phone's selection carries", () => {
    expect(lit("Plano:\n\n- comprar pão\n- lavar a louça\n\nfim", "Plano:\n\n• comprar pão\n• lavar")).toEqual([
      [0, "[Plano:]"],
      [1, "[comprar pão]"],
      [2, "[lavar] a louça"],
    ]);
  });

  test("a link lights whole: cut in two it would draw its site's icon twice", () => {
    expect(lit("Veja [o painel de custos](https://example.com/painel) hoje", "painel de custos hoje")).toEqual([
      [0, "Veja [o painel de custos hoje]"],
    ]);
  });

  test("repeated words light once, the first; words an edit took away light nothing", () => {
    expect(lit("sim, e sim", "sim")).toEqual([[0, "[sim], e sim"]]);
    expect(lit("mudou", "o que dizia")).toBeNull();
    // Only in a block of code: the message lights as a whole.
    expect(lit("veja\n\n```\nbun test\n```", "bun test")).toBeNull();
  });

  test("a message taller than the screen brings the passage to the middle, a short one stays", () => {
    expect(passageAim({ y: 100, height: 20, band: 600, top: 90 })).toBeNull();
    // 1,500 down the row, its middle in the middle of the 600 under the bar.
    expect(passageAim({ y: 1500, height: 20, band: 600, top: 90 })).toEqual({ viewPosition: 0, viewOffset: -1120 });
    // Taller than the band itself: from its start.
    expect(passageAim({ y: 700, height: 900, band: 600, top: 90 })).toEqual({ viewPosition: 0, viewOffset: -610 });
  });
});
