import { expect, test } from "bun:test";
import { findPassage, passageBlocks, passageParts } from "../src/lib/passage";
import { QUOTE_CHARS, type QuoteSource, quotePassage } from "../src/lib/quotes";

const source: QuoteSource = { kind: "message", messageId: "m-1" };

/** The words a found passage covers, its pieces joined with "|". */
const found = (pieces: string[], passage: string) => {
  const spot = findPassage(pieces, passage);
  if (!spot) return null;
  const { from, to } = spot;
  if (from.piece === to.piece) return pieces[from.piece]?.slice(from.at, to.at);
  return [
    pieces[from.piece]?.slice(from.at),
    ...pieces.slice(from.piece + 1, to.piece),
    pieces[to.piece]?.slice(0, to.at),
  ].join("|");
};

test("a passage is found across formatting, links and blocks", () => {
  expect(found(["Rodar a ", "migração", " de preços na sexta."], "a migração de preços")).toBe(
    "a |migração| de preços",
  );
  expect(found(["Primeiro parágrafo.", "Segundo aqui."], "parágrafo.\n\nSegundo")).toBe("parágrafo.|Segundo");
  expect(found(["linha um\nlinha dois"], "um linha dois")).toBe("um\nlinha dois");
});

test("a list's marks and an emoji don't get in the way", () => {
  expect(found(["Comprar pão", "Lavar a louça"], "• Comprar pão\n• Lavar a louça")).toBe("Comprar pão|Lavar a louça");
  expect(found(["Comprar pão", "Lavar a louça"], "1. Comprar pão\n2. Lavar a louça")).toBe("Comprar pão|Lavar a louça");
  expect(found(["Pronto ", "🎉", " até amanhã"], "🎉 até")).toBe("🎉| até");
  expect(found(["Pronto ", "🎉"], "🎉")).toBe("🎉");
});

test("repeated words: the first, as whole words before inside another one", () => {
  expect(findPassage(["sim e sim"], "sim")).toEqual({ from: { piece: 0, at: 0 }, to: { piece: 0, at: 3 } });
  expect(findPassage(["simples, sim"], "sim")?.from).toEqual({ piece: 0, at: 9 });
  expect(findPassage(["simples"], "sim")?.from).toEqual({ piece: 0, at: 0 });
});

test("one cut at the length limit is found by what it holds, and words no longer there are not", () => {
  const long = `${"palavra ".repeat(QUOTE_CHARS / 4)}fim`;
  expect(found([long], quotePassage(long))?.startsWith("palavra palavra")).toBe(true);
  expect(findPassage(["Editada desde então."], "o que dizia antes")).toBeNull();
  expect(findPassage([], "a")).toBeNull();
  expect(findPassage(["a"], " ")).toBeNull();
});

test("only a blockquote that is a passage of the message's quotes leads somewhere", () => {
  const body = "> sexta de manhã\nNa quinta.\n\n> digitado à mão\n\nfim";
  const blocks = passageBlocks(body, { quotes: [{ text: "sexta de manhã", line: 0, source }] });
  expect([...(blocks ?? [])]).toEqual([[0, { text: "sexta de manhã", source }]]);
  expect(passageBlocks("> digitado à mão", {})).toBeNull();
  // One the person went on writing in is no longer only the passage.
  expect(passageBlocks("> sexta\n> e mais", { quotes: [{ text: "sexta", line: 0, source }] })).toBeNull();
});

test("a message sent before, its quotes between the words, and one whose lines moved", () => {
  const quotes = [
    { text: "um\n\ndois", source },
    { text: "três", source: { kind: "file", artifactId: "f-1", title: "Plano" } },
  ];
  const body = "oi\n\n> um\n>\n> dois\nsim\n\n> três\nnão";
  expect(passageParts(body, { quotes })).toEqual([
    { body: "oi" },
    { body: "um\n\ndois", passage: { text: "um\n\ndois", source } },
    { body: "sim" },
    { body: "três", passage: { text: "três", source: quotes[1]?.source as QuoteSource } },
    { body: "não" },
  ]);
  const stale = { quotes: [{ text: "três", line: 0, source }] };
  expect(passageBlocks("uma linha nova\n\n> três\nnão", stale)?.has(1)).toBe(true);
  expect(passageParts("sem citação", {})).toBeNull();
});

test("a passage with no known source is still a passage, with nowhere to go", () => {
  expect(passageBlocks("> um\nsim", { quotes: [{ text: "um" }] })?.get(0)).toEqual({ text: "um", source: null });
});
